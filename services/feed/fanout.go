package main

// 팬아웃 정책.
//
// 하이브리드다. 일반 계정의 게시물은 작성 시점에 팔로워 타임라인으로 밀어 넣고(push),
// 팔로워가 임계를 넘는 계정은 밀지 않는다 — api 의 피드 조회가 그런 계정만 별도로 끌어온다(pull).
//
// 이유: 팔로워 100만 계정이 글 하나를 쓸 때마다 100만 건의 쓰기가 발생하면 그 한 번의 게시가
// 클러스터를 마비시킨다. 반대로 전부 pull 이면 평범한 사용자의 타임라인 조회가 매번 팔로잉
// 전체를 훑는 질의가 된다. 양쪽 다 흔한 경우가 비싸진다.

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
)

// FanoutDecision 은 한 게시물을 어떻게 배포할지의 판정이다.
type FanoutDecision struct {
	Strategy      string // PUSH | PULL
	FollowerCount int
	Reason        string
}

const (
	StrategyPush = "PUSH"
	StrategyPull = "PULL"
)

// Decide 는 팔로워 수로 전략을 고른다.
//
// 임계값은 설정으로 뺀다. 워크로드마다 손익분기가 다르고, 운영 중에 조정할 수 있어야 한다 —
// 코드에 박아두면 재배포 없이는 못 바꾼다.
func Decide(followerCount, threshold int) FanoutDecision {
	if followerCount > threshold {
		return FanoutDecision{
			Strategy:      StrategyPull,
			FollowerCount: followerCount,
			Reason:        "팔로워 수가 임계를 초과 — 조회 시점 병합에 위임",
		}
	}
	return FanoutDecision{
		Strategy:      StrategyPush,
		FollowerCount: followerCount,
		Reason:        "임계 이하 — 타임라인에 선반영",
	}
}

// FanoutJob 은 한 배치의 팬아웃 작업이다.
type FanoutJob struct {
	PostID        uuid.UUID
	AuthorID      uuid.UUID
	PostCreatedAt time.Time
}

// Fanout 은 게시물을 팔로워 타임라인에 배포한다.
//
// 팔로워를 배치로 끊어 처리한다. 전부 메모리에 올리면 팔로워 수만큼 힙이 커지고, 임계
// 근처(수천 명)에서도 한 번에 수 MB 가 된다. 배치 단위로 커밋하므로 중간에 실패해도
// 앞부분은 남고, 재시도는 유일 인덱스 덕에 멱등하다.
func (h *Handler) Fanout(ctx context.Context, job FanoutJob) error {
	const batchSize = 500

	var cursor uuid.UUID
	total := 0

	for {
		followers, err := h.repo.FollowerBatch(ctx, job.AuthorID, cursor, batchSize)
		if err != nil {
			return err
		}
		if len(followers) == 0 {
			break
		}

		if err := h.repo.InsertFeedEntries(ctx, job, followers); err != nil {
			return err
		}
		// 캐시는 best-effort 다. 실패해도 DB 정본이 남아 있어 다음 조회에서 재구축된다.
		if err := h.cache.PushToTimelines(ctx, followers, job); err != nil {
			slog.Warn("타임라인 캐시 반영 실패 — DB 정본으로 복구 가능",
				"postId", job.PostID, "error", err)
		}

		total += len(followers)
		cursor = followers[len(followers)-1]

		if len(followers) < batchSize {
			break
		}
	}

	h.metrics.FannedOut.Add(int64(total))
	slog.Info("팬아웃 완료", "postId", job.PostID, "authorId", job.AuthorID, "recipients", total)
	return nil
}

// Backfill 은 새 팔로워의 타임라인에 작성자의 최근 게시물을 채운다.
//
// 전량이 아니라 최근 N 건만 넣는다. 팔로우 한 번이 수천 건의 쓰기가 되면 안 되고,
// 사용자도 그만큼 거슬러 올라가지 않는다. 더 과거는 프로필에서 본다.
func (h *Handler) Backfill(ctx context.Context, followerID, authorID uuid.UUID, limit int) error {
	posts, err := h.repo.RecentPostsByAuthor(ctx, authorID, limit)
	if err != nil {
		return err
	}
	if len(posts) == 0 {
		return nil
	}

	for _, p := range posts {
		job := FanoutJob{PostID: p.PostID, AuthorID: authorID, PostCreatedAt: p.CreatedAt}
		if err := h.repo.InsertFeedEntries(ctx, job, []uuid.UUID{followerID}); err != nil {
			return err
		}
		if err := h.cache.PushToTimelines(ctx, []uuid.UUID{followerID}, job); err != nil {
			slog.Warn("백필 캐시 반영 실패", "postId", p.PostID, "error", err)
		}
	}

	h.metrics.Backfilled.Add(int64(len(posts)))
	slog.Info("백필 완료", "followerId", followerID, "authorId", authorID, "posts", len(posts))
	return nil
}
