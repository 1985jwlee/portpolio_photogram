package main

// 미디어 처리 파이프라인.
//
//   원본 조회 → 디코드 → 파생본 생성 → 업로드 → DB 반영 → MEDIA_PROCESSED 발행
//
// 어느 단계에서 실패하든 status=FAILED 로 이벤트를 낸다. 침묵하면 게시물이 PENDING_MEDIA 에
// 영구히 머물고, 작성자는 느린 건지 깨진 건지 구분할 수 없다.

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	pb "github.com/photogram/contracts/gen/go/photogram/v1"
)

type Handler struct {
	cfg      *Config
	repo     *Repository
	objects  *ObjectStore
	producer *Producer
	metrics  *Metrics
}

func NewHandler(cfg *Config, repo *Repository, objects *ObjectStore, producer *Producer, metrics *Metrics) *Handler {
	return &Handler{cfg: cfg, repo: repo, objects: objects, producer: producer, metrics: metrics}
}

type Job struct {
	Envelope *pb.EventEnvelope
	Payload  *pb.MediaUploaded
}

func (h *Handler) Handle(ctx context.Context, job Job) {
	started := time.Now()
	p := job.Payload
	traceID := job.Envelope.GetMeta().GetTraceId()
	log := slog.With("mediaId", p.GetMediaId(), "ownerId", p.GetOwnerId(), "traceId", traceID)

	mediaID, err := uuid.Parse(p.GetMediaId())
	if err != nil {
		// 파싱 불가능한 id 는 재시도해도 같다. 이벤트를 내지 않는 유일한 경우인데,
		// 어느 게시물에 속하는지조차 알 수 없어 알릴 대상이 없기 때문이다.
		log.Error("media_id 가 UUID 가 아니다 — 폐기", "error", err)
		h.metrics.Rejected.Add(1)
		return
	}
	ownerID, err := uuid.Parse(p.GetOwnerId())
	if err != nil {
		log.Error("owner_id 가 UUID 가 아니다 — 폐기", "error", err)
		h.metrics.Rejected.Add(1)
		return
	}

	// 자산 행을 먼저 확보한다. 이벤트가 먼저 도착하고 행이 없으면 상태를 기록할 곳이 없다.
	if err := h.repo.EnsureAsset(ctx, EnsureAssetInput{
		ID: mediaID, OwnerID: ownerID,
		ObjectKey: p.GetOriginalObjectKey(), MimeType: p.GetMimeType(), Bytes: int64(p.GetBytes()),
	}); err != nil {
		h.fail(ctx, mediaID, p, traceID, "자산 등록 실패: "+err.Error(), log)
		return
	}

	// PENDING → PROCESSING 전이로 소유권을 주장한다. 재전달로 두 워커가 같은 자산을 잡아도
	// 한쪽만 통과하므로, 같은 파생본을 두 번 만들고 두 번 발행하는 일이 없다.
	claimed, err := h.repo.ClaimForProcessing(ctx, mediaID)
	if err != nil {
		h.fail(ctx, mediaID, p, traceID, "상태 전이 실패: "+err.Error(), log)
		return
	}
	if !claimed {
		log.Info("이미 처리 중이거나 완료됨 — 건너뜀")
		h.metrics.Skipped.Add(1)
		return
	}

	variants, width, height, keys, err := h.process(ctx, mediaID, ownerID, p)
	if err != nil {
		h.fail(ctx, mediaID, p, traceID, err.Error(), log)
		return
	}

	if err := h.repo.MarkReady(ctx, mediaID, width, height, variants, keys); err != nil {
		// 오브젝트는 이미 올라가 있다. DB 반영 실패를 성공으로 발행하면 api 가 존재하지 않는
		// 레코드를 참조하게 되므로 실패로 처리한다. 올라간 오브젝트는 고아 정리 대상이 된다.
		h.fail(ctx, mediaID, p, traceID, "DB 반영 실패: "+err.Error(), log)
		return
	}

	h.publishProcessed(ctx, p, variants, keys, traceID, log)
	h.metrics.Succeeded.Add(1)
	h.metrics.ElapsedMillis.Add(time.Since(started).Milliseconds())
	log.Info("파생본 생성 완료", "variants", len(variants), "elapsedMs", time.Since(started).Milliseconds())
}

func (h *Handler) process(
	ctx context.Context, mediaID, ownerID uuid.UUID, p *pb.MediaUploaded,
) ([]RenderedVariant, int, int, map[string]string, error) {
	object, err := h.objects.Get(ctx, p.GetOriginalObjectKey())
	if err != nil {
		return nil, 0, 0, nil, fmt.Errorf("원본 조회 실패: %w", err)
	}
	defer func() { _ = object.Close() }()

	source, err := DecodeSource(object, h.cfg.MaxSourceBytes)
	if err != nil {
		return nil, 0, 0, nil, err
	}

	variants, err := RenderVariants(source, VariantSpecs)
	if err != nil {
		return nil, 0, 0, nil, err
	}

	ymd := time.Now().UTC().Format("2006/01/02")
	keys := make(map[string]string, len(variants))
	for _, v := range variants {
		key := VariantObjectKey(ownerID.String(), mediaID.String(), v.Kind, ymd)
		if err := h.objects.PutBytes(ctx, key, v.Data, "image/jpeg"); err != nil {
			return nil, 0, 0, nil, fmt.Errorf("%s 업로드 실패: %w", v.Kind, err)
		}
		keys[v.Kind] = key
	}

	return variants, source.Width, source.Height, keys, nil
}

func (h *Handler) fail(ctx context.Context, mediaID uuid.UUID, p *pb.MediaUploaded, traceID, reason string, log *slog.Logger) {
	h.metrics.Failed.Add(1)
	log.Error("미디어 처리 실패", "reason", reason)

	if err := h.repo.MarkFailed(ctx, mediaID, reason); err != nil {
		log.Error("실패 상태 기록조차 실패", "error", err)
	}

	envelope := NewEnvelope(traceID)
	envelope.Payload = &pb.EventEnvelope_MediaProcessed{
		MediaProcessed: &pb.MediaProcessed{
			MediaId:       p.GetMediaId(),
			OwnerId:       p.GetOwnerId(),
			Status:        pb.MediaProcessed_MEDIA_STATUS_FAILED,
			FailureReason: strPtr(truncate(reason, 300)),
		},
	}
	if err := h.producer.Publish(ctx, h.cfg.Topic(TopicMediaProcessed), p.GetMediaId(), envelope); err != nil {
		log.Error("실패 이벤트 발행 실패", "error", err)
	}
}

func (h *Handler) publishProcessed(
	ctx context.Context, p *pb.MediaUploaded, variants []RenderedVariant,
	keys map[string]string, traceID string, log *slog.Logger,
) {
	pbVariants := make([]*pb.MediaVariant, 0, len(variants))
	for _, v := range variants {
		pbVariants = append(pbVariants, &pb.MediaVariant{
			Kind:      variantKindToProto(v.Kind),
			ObjectKey: keys[v.Kind],
			Width:     uint32(v.Width),
			Height:    uint32(v.Height),
			Bytes:     uint64(v.Bytes),
		})
	}

	envelope := NewEnvelope(traceID)
	envelope.Payload = &pb.EventEnvelope_MediaProcessed{
		MediaProcessed: &pb.MediaProcessed{
			MediaId:  p.GetMediaId(),
			OwnerId:  p.GetOwnerId(),
			Status:   pb.MediaProcessed_MEDIA_STATUS_READY,
			Variants: pbVariants,
		},
	}

	if err := h.producer.Publish(ctx, h.cfg.Topic(TopicMediaProcessed), p.GetMediaId(), envelope); err != nil {
		// DB 는 이미 READY 다. 이벤트를 못 보내면 게시물이 PENDING_MEDIA 에 남는데,
		// 재처리 스윕이 READY 상태 자산의 미발행 건을 다시 내보내 수습한다.
		log.Error("완료 이벤트 발행 실패 — 재처리 스윕 대상", "error", err)
	}
}

func variantKindToProto(kind string) pb.MediaVariantKind {
	switch kind {
	case "THUMB":
		return pb.MediaVariantKind_MEDIA_VARIANT_KIND_THUMB
	case "SMALL":
		return pb.MediaVariantKind_MEDIA_VARIANT_KIND_SMALL
	case "MEDIUM":
		return pb.MediaVariantKind_MEDIA_VARIANT_KIND_MEDIUM
	case "LARGE":
		return pb.MediaVariantKind_MEDIA_VARIANT_KIND_LARGE
	default:
		return pb.MediaVariantKind_MEDIA_VARIANT_KIND_UNSPECIFIED
	}
}

func strPtr(s string) *string { return &s }
