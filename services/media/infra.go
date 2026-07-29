package main

// 인프라 클라이언트 — 오브젝트 스토리지, Ent 레포지토리.

import (
	"bytes"
	"context"
	"fmt"
	"net/url"
	"time"

	"database/sql"
	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"

	"github.com/google/uuid"
	_ "github.com/lib/pq"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/photogram/media-service/ent"
	"github.com/photogram/media-service/ent/mediaasset"
	"github.com/photogram/media-service/ent/mediavariant"
)

// ------------------------------------------------------------ 오브젝트 스토리지

type ObjectStore struct {
	client *minio.Client
	bucket string
}

func NewObjectStore(cfg *Config) (*ObjectStore, error) {
	client, err := minio.New(cfg.S3Endpoint, &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.S3AccessKey, cfg.S3SecretKey, ""),
		Secure: cfg.S3UseSSL,
	})
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	exists, err := client.BucketExists(ctx, cfg.S3Bucket)
	if err != nil {
		return nil, fmt.Errorf("오브젝트 스토리지에 접근할 수 없다: %w", err)
	}
	if !exists {
		// 버킷을 자동 생성하지 않는다. 오타 난 버킷명으로 조용히 새 버킷이 만들어지면
		// 데이터가 두 곳으로 갈라지고 한참 뒤에 발견된다.
		return nil, fmt.Errorf("버킷 %q 가 존재하지 않는다", cfg.S3Bucket)
	}
	return &ObjectStore{client: client, bucket: cfg.S3Bucket}, nil
}

func (o *ObjectStore) Get(ctx context.Context, key string) (*minio.Object, error) {
	return o.client.GetObject(ctx, o.bucket, key, minio.GetObjectOptions{})
}

func (o *ObjectStore) PutBytes(ctx context.Context, key string, data []byte, contentType string) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	_, err := o.client.PutObject(ctx, o.bucket, key,
		bytes.NewReader(data), int64(len(data)),
		minio.PutObjectOptions{ContentType: contentType})
	return err
}

func (o *ObjectStore) Remove(ctx context.Context, key string) error {
	return o.client.RemoveObject(ctx, o.bucket, key, minio.RemoveObjectOptions{})
}

// ------------------------------------------------------------------- 레포지토리

type Repository struct {
	client *ent.Client
	db     *sql.DB
}

// withSearchPath 는 DSN 에 search_path 를 붙인다.
//
// Ent 의 Schema.Create 는 DDL 에 스키마를 붙이지 않는다(주석의 Schema 는 *질의* 에만 쓰인다).
// 그대로 두면 테이블이 public 에 생기는 반면 런타임 질의는 스키마를 붙여 나가므로,
// "마이그레이션은 성공했는데 모든 질의가 relation does not exist" 인 상태가 된다 —
// 로그만 보면 원인이 드러나지 않는다.
//
// lib/pq 는 연결 문자열의 미지의 키를 서버 런타임 파라미터로 전달하므로 search_path 가 먹는다.
func withSearchPath(dsn, schemaName string) (string, error) {
	u, err := url.Parse(dsn)
	if err != nil {
		return "", fmt.Errorf("DATABASE_URL 형식이 올바르지 않다: %w", err)
	}
	q := u.Query()
	if q.Get("search_path") == "" {
		q.Set("search_path", schemaName)
		u.RawQuery = q.Encode()
	}
	return u.String(), nil
}

func NewRepository(dsn string) (*Repository, error) {
	scoped, err := withSearchPath(dsn, "media")
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("postgres", scoped)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(30 * time.Minute)
	// ConnMaxIdleTime 이 없으면 풀의 유휴 커넥션이 서버의 idle timeout 보다 오래 살아남아,
	// 한동안 조용하다가 들어온 첫 질의가 끊긴 커넥션을 잡는다.
	db.SetConnMaxIdleTime(5 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("데이터베이스에 연결할 수 없다: %w", err)
	}

	driver := entsql.OpenDB(dialect.Postgres, db)
	return &Repository{client: ent.NewClient(ent.Driver(driver)), db: db}, nil
}

// Migrate 는 Ent 스키마를 적용한다.
//
// 기동 시 1회 적용한다 — api·notification-service 와 같은 정책이다. 단일 인스턴스 배포를
// 전제로 하며, 다중 인스턴스로 가면 배포 파이프라인의 별도 단계로 빼야 한다.
//
// 실패하면 기동을 중단시킨다. 테이블 없이 떠도 헬스체크는 통과하고 컨슈머도 붙기 때문에,
// 증상은 "이벤트를 받긴 하는데 전부 처리 실패" 로만 나타나 원인이 늦게 드러난다.
func (r *Repository) Migrate(ctx context.Context) error {
	return r.client.Schema.Create(ctx)
}

func (r *Repository) Client() *ent.Client { return r.client }
func (r *Repository) DB() *sql.DB         { return r.db }
func (r *Repository) Close() error        { return r.db.Close() }

func (r *Repository) Ping(ctx context.Context) error { return r.db.PingContext(ctx) }

// ClaimForProcessing 은 자산을 PROCESSING 으로 전이시키며 소유권을 주장한다.
//
// PENDING 인 경우에만 갱신되므로, 재전달로 두 워커가 같은 자산을 잡아도 한쪽만 통과한다.
// 조회 후 갱신하면 그 사이에 둘 다 PENDING 을 보는 창이 남는다.
func (r *Repository) ClaimForProcessing(ctx context.Context, id uuid.UUID) (bool, error) {
	affected, err := r.client.MediaAsset.Update().
		Where(mediaasset.IDEQ(id), mediaasset.StatusEQ(mediaasset.StatusPENDING)).
		SetStatus(mediaasset.StatusPROCESSING).
		AddAttempts(1).
		Save(ctx)
	if err != nil {
		return false, err
	}
	return affected > 0, nil
}

func (r *Repository) EnsureAsset(ctx context.Context, in EnsureAssetInput) error {
	// 업서트. MEDIA_UPLOADED 는 at-least-once 라 같은 자산이 두 번 도착할 수 있다.
	return r.client.MediaAsset.Create().
		SetID(in.ID).
		SetOwnerID(in.OwnerID).
		SetOriginalObjectKey(in.ObjectKey).
		SetMimeType(in.MimeType).
		SetBytes(in.Bytes).
		SetStatus(mediaasset.StatusPENDING).
		OnConflictColumns(mediaasset.FieldID).
		DoNothing().
		Exec(ctx)
}

type EnsureAssetInput struct {
	ID        uuid.UUID
	OwnerID   uuid.UUID
	ObjectKey string
	MimeType  string
	Bytes     int64
}

func (r *Repository) MarkReady(ctx context.Context, id uuid.UUID, width, height int, variants []RenderedVariant, keys map[string]string) error {
	tx, err := r.client.Tx(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.MediaAsset.UpdateOneID(id).
		SetStatus("READY").
		SetWidth(width).
		SetHeight(height).
		ClearFailureReason().
		Save(ctx); err != nil {
		return err
	}

	for _, v := range variants {
		// 변형본은 업서트한다. 재처리 시 (자산, 종류) 유일 인덱스가 중복을 막으며,
		// 이 제약이 없으면 재시도마다 고아 오브젝트 키가 쌓인다.
		if err := tx.MediaVariant.Create().
			SetKind(mediavariant.Kind(v.Kind)).
			SetObjectKey(keys[v.Kind]).
			SetWidth(v.Width).
			SetHeight(v.Height).
			SetBytes(v.Bytes).
			SetAssetID(id).
			OnConflictColumns("object_key").
			DoNothing().
			Exec(ctx); err != nil {
			return err
		}
	}

	return tx.Commit()
}

func (r *Repository) MarkFailed(ctx context.Context, id uuid.UUID, reason string) error {
	_, err := r.client.MediaAsset.UpdateOneID(id).
		SetStatus("FAILED").
		SetFailureReason(truncate(reason, 500)).
		Save(ctx)
	return err
}

func truncate(s string, max int) string {
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max]) + "…"
}
