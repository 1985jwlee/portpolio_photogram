package main

// 인프라 — Ent 레포지토리(정본) + Redis 타임라인 캐시(읽기 경로).
//
// 이중으로 유지하는 이유: Redis 만 두면 재시작이 전 사용자 타임라인 소실이 되고, DB 만 두면
// 피드 조회가 매번 조인 질의가 된다. DB 가 정본이고 캐시는 그로부터 재구축 가능하다.

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"

	"github.com/google/uuid"
	_ "github.com/lib/pq"
	"github.com/redis/go-redis/v9"

	"github.com/photogram/feed-service/ent"
	"github.com/photogram/feed-service/ent/authorpost"
	"github.com/photogram/feed-service/ent/feedentry"
	"github.com/photogram/feed-service/ent/followedge"
)

// ------------------------------------------------------------------ 레포지토리

type Repository struct {
	client *ent.Client
	db     *sql.DB
	cfg    *Config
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

func NewRepository(cfg *Config) (*Repository, error) {
	scoped, err := withSearchPath(cfg.DatabaseURL, "feed")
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
	// 없으면 풀의 유휴 커넥션이 서버 idle timeout 보다 오래 살아남아, 한동안 조용하다가
	// 들어온 첫 질의가 끊긴 커넥션을 잡는다.
	db.SetConnMaxIdleTime(5 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("데이터베이스에 연결할 수 없다: %w", err)
	}

	driver := entsql.OpenDB(dialect.Postgres, db)
	return &Repository{client: ent.NewClient(ent.Driver(driver)), db: db, cfg: cfg}, nil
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

func (r *Repository) Ping(ctx context.Context) error { return r.db.PingContext(ctx) }
func (r *Repository) Close() error                   { return r.db.Close() }

// --- 팔로우 그래프 프로젝션 ---

// AddFollowEdge 는 SOCIAL_FOLLOWED(ACCEPTED) 를 반영한다.
//
// 업서트다. Kafka 는 at-least-once 라 같은 이벤트가 두 번 온다 — 유일 인덱스가 중복을 막고,
// 조회 후 삽입은 그 사이에 둘 다 통과하는 창을 남긴다.
func (r *Repository) AddFollowEdge(ctx context.Context, followerID, followeeID uuid.UUID) error {
	return r.client.FollowEdge.Create().
		SetFollowerID(followerID).
		SetFolloweeID(followeeID).
		OnConflictColumns(followedge.FieldFollowerID, followedge.FieldFolloweeID).
		DoNothing().
		Exec(ctx)
}

func (r *Repository) RemoveFollowEdge(ctx context.Context, followerID, followeeID uuid.UUID) error {
	_, err := r.client.FollowEdge.Delete().
		Where(followedge.FollowerIDEQ(followerID), followedge.FolloweeIDEQ(followeeID)).
		Exec(ctx)
	return err
}

func (r *Repository) FollowerCount(ctx context.Context, followeeID uuid.UUID) (int, error) {
	return r.client.FollowEdge.Query().Where(followedge.FolloweeIDEQ(followeeID)).Count(ctx)
}

// FollowerBatch 는 팔로워를 id 순서로 끊어 읽는다.
//
// 커서 기반이라 팔로워가 많아도 한꺼번에 메모리에 올리지 않는다. OFFSET 페이징은 뒤로
// 갈수록 건너뛴 행을 매번 다시 훑어 느려진다.
func (r *Repository) FollowerBatch(ctx context.Context, followeeID, after uuid.UUID, limit int) ([]uuid.UUID, error) {
	query := r.client.FollowEdge.Query().Where(followedge.FolloweeIDEQ(followeeID))
	if after != uuid.Nil {
		query = query.Where(followedge.FollowerIDGT(after))
	}
	edges, err := query.Order(ent.Asc(followedge.FieldFollowerID)).Limit(limit).All(ctx)
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, 0, len(edges))
	for _, e := range edges {
		ids = append(ids, e.FollowerID)
	}
	return ids, nil
}

// --- 게시물 프로젝션 ---

type PostRef struct {
	PostID    uuid.UUID
	CreatedAt time.Time
}

func (r *Repository) UpsertAuthorPost(ctx context.Context, postID, authorID uuid.UUID, createdAt time.Time, visibility string) error {
	return r.client.AuthorPost.Create().
		SetID(postID).
		SetAuthorID(authorID).
		SetPostCreatedAt(createdAt).
		SetVisibility(authorpost.Visibility(visibility)).
		OnConflictColumns(authorpost.FieldID).
		DoNothing().
		Exec(ctx)
}

func (r *Repository) MarkPostDeleted(ctx context.Context, postID uuid.UUID) error {
	_, err := r.client.AuthorPost.UpdateOneID(postID).SetDeletedAt(time.Now()).Save(ctx)
	if ent.IsNotFound(err) {
		// 삭제가 생성보다 먼저 도착했다. 파티션 키가 작성자라 순서가 보장되지만,
		// 백필 중이거나 리밸런스 직후에는 발생할 수 있다. 무시하는 것이 안전하다 —
		// 생성 이벤트가 오면 그때 정상 반영되고, 사용자에게는 이미 지운 글이다.
		return nil
	}
	return err
}

// RecentPostsByAuthor 는 백필 대상 게시물을 최신순으로 돌려준다.
func (r *Repository) RecentPostsByAuthor(ctx context.Context, authorID uuid.UUID, limit int) ([]PostRef, error) {
	posts, err := r.client.AuthorPost.Query().
		Where(
			authorpost.AuthorIDEQ(authorID),
			authorpost.DeletedAtIsNil(),
			// PRIVATE 은 작성자만 본다 — 백필해도 결국 api 의 가시성 필터가 걸러낸다.
			// 여기서 미리 빼면 쓸모없는 타임라인 행을 만들지 않는다.
			authorpost.VisibilityNEQ(authorpost.VisibilityPRIVATE),
		).
		Order(ent.Desc(authorpost.FieldPostCreatedAt)).
		Limit(limit).
		All(ctx)
	if err != nil {
		return nil, err
	}
	refs := make([]PostRef, 0, len(posts))
	for _, p := range posts {
		refs = append(refs, PostRef{PostID: p.ID, CreatedAt: p.PostCreatedAt})
	}
	return refs, nil
}

// --- 타임라인 항목 ---

// InsertFeedEntries 는 한 게시물을 여러 소유자의 타임라인에 넣는다.
//
// 벌크 + 업서트. 한 건씩 넣으면 팔로워 수만큼 왕복이 발생하고, 업서트가 없으면 재전달이
// 중복 항목을 만든다.
func (r *Repository) InsertFeedEntries(ctx context.Context, job FanoutJob, owners []uuid.UUID) error {
	if len(owners) == 0 {
		return nil
	}
	builders := make([]*ent.FeedEntryCreate, 0, len(owners))
	for _, owner := range owners {
		builders = append(builders, r.client.FeedEntry.Create().
			SetOwnerID(owner).
			SetPostID(job.PostID).
			SetAuthorID(job.AuthorID).
			SetPostCreatedAt(job.PostCreatedAt))
	}
	return r.client.FeedEntry.CreateBulk(builders...).
		OnConflictColumns(feedentry.FieldOwnerID, feedentry.FieldPostID).
		DoNothing().
		Exec(ctx)
}

// RemovePostEntries 는 삭제된 게시물을 전 타임라인에서 걷어내고 영향받은 소유자를 돌려준다.
// 캐시에서도 지워야 하므로 소유자 목록이 필요하다.
func (r *Repository) RemovePostEntries(ctx context.Context, postID uuid.UUID) ([]uuid.UUID, error) {
	entries, err := r.client.FeedEntry.Query().Where(feedentry.PostIDEQ(postID)).All(ctx)
	if err != nil {
		return nil, err
	}
	owners := make([]uuid.UUID, 0, len(entries))
	for _, e := range entries {
		owners = append(owners, e.OwnerID)
	}
	if _, err := r.client.FeedEntry.Delete().Where(feedentry.PostIDEQ(postID)).Exec(ctx); err != nil {
		return nil, err
	}
	return owners, nil
}

// RemoveAuthorEntries 는 언팔로우 시 해당 작성자의 항목만 걷어낸다.
func (r *Repository) RemoveAuthorEntries(ctx context.Context, ownerID, authorID uuid.UUID) ([]uuid.UUID, error) {
	entries, err := r.client.FeedEntry.Query().
		Where(feedentry.OwnerIDEQ(ownerID), feedentry.AuthorIDEQ(authorID)).
		All(ctx)
	if err != nil {
		return nil, err
	}
	postIDs := make([]uuid.UUID, 0, len(entries))
	for _, e := range entries {
		postIDs = append(postIDs, e.PostID)
	}
	if _, err := r.client.FeedEntry.Delete().
		Where(feedentry.OwnerIDEQ(ownerID), feedentry.AuthorIDEQ(authorID)).
		Exec(ctx); err != nil {
		return nil, err
	}
	return postIDs, nil
}

// ------------------------------------------------------------------ 캐시

type Cache struct {
	client *redis.Client
	prefix string
	maxLen int64
}

func NewCache(cfg *Config) (*Cache, error) {
	opts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		return nil, fmt.Errorf("REDIS_URL 파싱 실패: %w", err)
	}
	opts.DialTimeout = 5 * time.Second
	opts.ReadTimeout = 3 * time.Second
	opts.WriteTimeout = 3 * time.Second

	return &Cache{
		client: redis.NewClient(opts),
		prefix: cfg.RedisKeyPrefix(),
		maxLen: int64(cfg.TimelineMaxLength),
	}, nil
}

// timelineKey 는 api 의 RedisSchema.timeline 과 같은 형식이어야 한다.
// 다르면 여기서 쓰는 키와 api 가 읽는 키가 갈려 캐시가 영원히 비어 보인다.
func (c *Cache) timelineKey(userID uuid.UUID) string {
	return fmt.Sprintf("%s:timeline:%s", c.prefix, userID.String())
}

// PushToTimelines 는 게시물을 여러 타임라인에 넣고 길이를 잘라낸다.
//
// 트림이 없으면 활동적인 계정을 팔로우한 사용자의 집합이 무한히 커지고, Redis 메모리가
// "누구도 스크롤하지 않을 과거" 까지 떠안는다.
func (c *Cache) PushToTimelines(ctx context.Context, owners []uuid.UUID, job FanoutJob) error {
	if len(owners) == 0 {
		return nil
	}
	score := float64(job.PostCreatedAt.UnixMilli())
	member := job.PostID.String()

	pipe := c.client.Pipeline()
	for _, owner := range owners {
		key := c.timelineKey(owner)
		pipe.ZAdd(ctx, key, redis.Z{Score: score, Member: member})
		pipe.ZRemRangeByRank(ctx, key, 0, -(c.maxLen + 1))
		pipe.Expire(ctx, key, 24*time.Hour)
	}
	_, err := pipe.Exec(ctx)
	return err
}

func (c *Cache) RemoveFromTimelines(ctx context.Context, owners []uuid.UUID, postID uuid.UUID) error {
	if len(owners) == 0 {
		return nil
	}
	pipe := c.client.Pipeline()
	for _, owner := range owners {
		pipe.ZRem(ctx, c.timelineKey(owner), postID.String())
	}
	_, err := pipe.Exec(ctx)
	return err
}

func (c *Cache) RemoveManyFromTimeline(ctx context.Context, owner uuid.UUID, postIDs []uuid.UUID) error {
	if len(postIDs) == 0 {
		return nil
	}
	members := make([]any, 0, len(postIDs))
	for _, id := range postIDs {
		members = append(members, id.String())
	}
	return c.client.ZRem(ctx, c.timelineKey(owner), members...).Err()
}

func (c *Cache) Ping(ctx context.Context) error { return c.client.Ping(ctx).Err() }
func (c *Cache) Close() error                   { return c.client.Close() }
