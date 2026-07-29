package schema

// 타임라인 항목 (push 팬아웃 결과).
//
// Redis 캐시와 이중으로 유지한다. Redis 는 읽기 경로용이고 이 테이블은 정본이다 —
// 캐시가 비워지거나 노드가 교체되면 여기서 재구축한다. 캐시만 두면 Redis 재시작이
// 전 사용자의 타임라인 소실이 된다.

import (
	"time"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
	"github.com/google/uuid"
)

type FeedEntry struct {
	ent.Schema
}

func (FeedEntry) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entsql.Annotation{Schema: "feed", Table: "feed_entry"},
	}
}

func (FeedEntry) Fields() []ent.Field {
	return []ent.Field{
		field.UUID("id", uuid.UUID{}).Default(uuid.New),
		// 이 항목이 보일 사용자.
		field.UUID("owner_id", uuid.UUID{}),
		field.UUID("post_id", uuid.UUID{}),
		// 언팔로우 시 이 작성자의 항목만 지우기 위해 들고 있는다. post 를 조회해 알아내려면
		// api 의 테이블을 읽어야 하고, 그것이 바로 피하려는 결합이다.
		field.UUID("author_id", uuid.UUID{}),
		// 게시물 생성 시각. 정렬 키이자 Redis sorted set 의 score 다.
		field.Time("post_created_at"),
		field.Time("created_at").Default(time.Now).Immutable(),
	}
}

func (FeedEntry) Indexes() []ent.Index {
	return []ent.Index{
		// 타임라인 조회: 소유자의 최신순.
		index.Fields("owner_id", "post_created_at"),
		// 게시물 삭제 시 전 타임라인에서 제거.
		index.Fields("post_id"),
		// 언팔로우 시 (소유자, 작성자) 조합으로 일괄 삭제.
		index.Fields("owner_id", "author_id"),
		// 중복 팬아웃 방지. 이벤트 재전달이 같은 항목을 두 번 넣지 못한다.
		index.Fields("owner_id", "post_id").Unique(),
	}
}
