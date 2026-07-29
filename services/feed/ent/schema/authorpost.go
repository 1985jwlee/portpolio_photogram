package schema

// 작성자별 게시물 프로젝션.
//
// POST_CREATED 를 받을 때마다 팬아웃 전략과 무관하게 기록한다. 두 가지에 쓰인다:
//   - 백필: 새 팔로워의 타임라인에 넣을 "작성자의 최근 게시물" 을 알아야 하는데,
//     feed_entry 에는 이미 누군가 팔로우한 게시물만 있다.
//   - PULL 경로: 고팔로워 계정의 게시물을 조회 시점에 끌어올 때의 원본 목록.
//
// api 의 core.post_data 를 읽으면 이 테이블이 필요 없지만, 그러면 서비스 경계가 무너진다.

import (
	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
	"github.com/google/uuid"
)

type AuthorPost struct {
	ent.Schema
}

func (AuthorPost) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entsql.Annotation{Schema: "feed", Table: "author_post"},
	}
}

func (AuthorPost) Fields() []ent.Field {
	return []ent.Field{
		// api 가 발급한 post_id 를 그대로 PK 로 쓴다. 자체 id 를 만들면 이벤트마다 두 개의
		// 식별자가 오가고 어느 쪽이 정본인지 매번 헷갈린다.
		field.UUID("id", uuid.UUID{}),
		field.UUID("author_id", uuid.UUID{}),
		field.Time("post_created_at"),
		// 가시성은 api 가 최종 판정하지만, PULL 경로에서 명백히 볼 수 없는 것을 미리
		// 걸러내면 불필요한 왕복이 줄어든다.
		field.Enum("visibility").Values("PUBLIC", "FOLLOWERS", "PRIVATE").Default("PUBLIC"),
		field.Time("deleted_at").Optional().Nillable(),
	}
}

func (AuthorPost) Indexes() []ent.Index {
	return []ent.Index{
		// 백필·PULL 질의: 작성자의 최신순.
		index.Fields("author_id", "post_created_at"),
	}
}
