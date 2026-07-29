package main

// 이벤트 핸들러.
//
// 네 종류를 처리한다:
//   POST_CREATED       → 게시물 프로젝션 기록 + (임계 이하면) 팔로워 타임라인에 팬아웃
//   POST_DELETED       → 전 타임라인에서 제거
//   SOCIAL_FOLLOWED    → 팔로우 엣지 추가 + (ACCEPTED 면) 최근 게시물 백필
//   SOCIAL_UNFOLLOWED  → 엣지 제거 + 해당 작성자 항목 회수

import (
	"context"
	"log/slog"

	"github.com/google/uuid"
	pb "github.com/photogram/contracts/gen/go/photogram/v1"
)

type Handler struct {
	cfg     *Config
	repo    *Repository
	cache   *Cache
	metrics *Metrics
}

func NewHandler(cfg *Config, repo *Repository, cache *Cache, metrics *Metrics) *Handler {
	return &Handler{cfg: cfg, repo: repo, cache: cache, metrics: metrics}
}

// Handle 은 봉투를 종류별로 분기한다. 에러를 돌려주면 컨슈머가 기록하고 오프셋은 전진한다.
func (h *Handler) Handle(ctx context.Context, envelope *pb.EventEnvelope) error {
	traceID := envelope.GetMeta().GetTraceId()

	switch {
	case envelope.GetPostCreated() != nil:
		return h.onPostCreated(ctx, envelope.GetPostCreated(), traceID)
	case envelope.GetPostDeleted() != nil:
		return h.onPostDeleted(ctx, envelope.GetPostDeleted(), traceID)
	case envelope.GetSocialFollowed() != nil:
		return h.onFollowed(ctx, envelope.GetSocialFollowed(), traceID)
	case envelope.GetSocialUnfollowed() != nil:
		return h.onUnfollowed(ctx, envelope.GetSocialUnfollowed(), traceID)
	default:
		// 구독한 토픽에 기대하지 않은 타입이 흘러왔다. 계약 위반이라 재시도해도 같다.
		slog.Warn("처리 대상이 아닌 페이로드 — 건너뜀", "eventId", envelope.GetMeta().GetEventId())
		return nil
	}
}

func (h *Handler) onPostCreated(ctx context.Context, p *pb.PostCreated, traceID string) error {
	postID, err := uuid.Parse(p.GetPostId())
	if err != nil {
		return nil // 파싱 불가 id 는 재시도해도 같다
	}
	authorID, err := uuid.Parse(p.GetAuthorId())
	if err != nil {
		return nil
	}

	createdAt := p.GetCreatedAt().AsTime()
	log := slog.With("postId", postID, "authorId", authorID, "traceId", traceID)

	// 프로젝션을 먼저 기록한다. 팬아웃이 실패해도 백필·PULL 경로가 이 게시물을 알고 있어야 한다.
	if err := h.repo.UpsertAuthorPost(ctx, postID, authorID, createdAt, visibilityName(p.GetVisibility())); err != nil {
		return err
	}

	// PRIVATE 은 작성자만 본다. 팬아웃해도 api 의 가시성 필터가 전부 걸러내므로,
	// 쓸모없는 타임라인 행을 만들지 않는다.
	if p.GetVisibility() == pb.Visibility_VISIBILITY_PRIVATE {
		log.Info("PRIVATE 게시물 — 팬아웃 생략")
		return nil
	}

	followerCount, err := h.repo.FollowerCount(ctx, authorID)
	if err != nil {
		return err
	}

	decision := Decide(followerCount, h.cfg.HighFanoutThreshold)
	if decision.Strategy == StrategyPull {
		// 밀지 않는다. api 의 피드 조회가 이 작성자를 별도로 끌어온다 — 팔로워 100만 계정의
		// 게시 한 번이 100만 건의 쓰기가 되는 것을 막는 지점이다.
		h.metrics.PullDecisions.Add(1)
		log.Info("PULL 전략", "followers", followerCount, "reason", decision.Reason)
		return nil
	}

	h.metrics.PushDecisions.Add(1)
	return h.Fanout(ctx, FanoutJob{PostID: postID, AuthorID: authorID, PostCreatedAt: createdAt})
}

func (h *Handler) onPostDeleted(ctx context.Context, p *pb.PostDeleted, traceID string) error {
	postID, err := uuid.Parse(p.GetPostId())
	if err != nil {
		return nil
	}

	if err := h.repo.MarkPostDeleted(ctx, postID); err != nil {
		return err
	}

	owners, err := h.repo.RemovePostEntries(ctx, postID)
	if err != nil {
		return err
	}
	// 캐시는 best-effort. 실패해도 api 가 조회 시 존재하지 않는 게시물을 걸러낸다.
	if err := h.cache.RemoveFromTimelines(ctx, owners, postID); err != nil {
		slog.Warn("삭제 캐시 반영 실패 — 조회 시 필터로 수습", "postId", postID, "error", err)
	}

	h.metrics.Removed.Add(int64(len(owners)))
	slog.Info("게시물 회수", "postId", postID, "owners", len(owners), "traceId", traceID)
	return nil
}

func (h *Handler) onFollowed(ctx context.Context, p *pb.SocialFollowed, traceID string) error {
	followerID, err := uuid.Parse(p.GetFollowerId())
	if err != nil {
		return nil
	}
	followeeID, err := uuid.Parse(p.GetFolloweeId())
	if err != nil {
		return nil
	}

	// PENDING 에는 반응하지 않는다. 승인 대기 중인 요청을 팔로우로 취급하면 비공개 계정의
	// 게시물이 승인 전에 타임라인으로 샌다 — 이 한 줄이 비공개 계정 정책의 마지막 방어선이다.
	if p.GetStatus() != pb.FollowStatus_FOLLOW_STATUS_ACCEPTED {
		slog.Info("PENDING 팔로우 — 백필 생략", "followerId", followerID, "followeeId", followeeID)
		return nil
	}

	if err := h.repo.AddFollowEdge(ctx, followerID, followeeID); err != nil {
		return err
	}

	slog.Info("팔로우 엣지 추가", "followerId", followerID, "followeeId", followeeID, "traceId", traceID)
	return h.Backfill(ctx, followerID, followeeID, h.cfg.BackfillLimit)
}

func (h *Handler) onUnfollowed(ctx context.Context, p *pb.SocialUnfollowed, traceID string) error {
	followerID, err := uuid.Parse(p.GetFollowerId())
	if err != nil {
		return nil
	}
	followeeID, err := uuid.Parse(p.GetFolloweeId())
	if err != nil {
		return nil
	}

	if err := h.repo.RemoveFollowEdge(ctx, followerID, followeeID); err != nil {
		return err
	}

	// 그 작성자의 항목만 걷어낸다. 타임라인 전체를 비우면 다른 팔로잉의 게시물까지 사라진다.
	postIDs, err := h.repo.RemoveAuthorEntries(ctx, followerID, followeeID)
	if err != nil {
		return err
	}
	if err := h.cache.RemoveManyFromTimeline(ctx, followerID, postIDs); err != nil {
		slog.Warn("언팔로우 캐시 반영 실패", "followerId", followerID, "error", err)
	}

	h.metrics.Removed.Add(int64(len(postIDs)))
	slog.Info("언팔로우 회수", "followerId", followerID, "followeeId", followeeID,
		"posts", len(postIDs), "traceId", traceID)
	return nil
}

// visibilityName 은 protobuf enum 을 Ent enum 문자열로 바꾼다.
// 미지정은 PUBLIC 으로 본다 — 구버전 프로듀서가 필드를 안 채웠을 때의 안전한 기본값이다.
func visibilityName(v pb.Visibility) string {
	switch v {
	case pb.Visibility_VISIBILITY_FOLLOWERS:
		return "FOLLOWERS"
	case pb.Visibility_VISIBILITY_PRIVATE:
		return "PRIVATE"
	default:
		return "PUBLIC"
	}
}
