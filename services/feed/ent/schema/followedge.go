package schema

// 팔로우 그래프 프로젝션.
//
// 원본은 api 의 core.follow_data 이지만 feed-service 는 그것을 읽지 않는다. 대신
// SOCIAL_FOLLOWED / SOCIAL_UNFOLLOWED 이벤트로 자기 사본을 만든다.
//
// 왜 이렇게 하는가:
//   - 남의 서비스 테이블을 직접 읽으면 스키마 변경이 곧 다른 서비스의 장애가 된다.
//     경계가 DB 스키마인 이유가 사라진다.
//   - 팬아웃은 게시 1건당 팔로워 수만큼의 조회를 한다. 그 부하를 api 의 DB 로 보내면
//     사용자 요청 경로와 배치 작업이 같은 커넥션 풀을 두고 경쟁한다.
//
// 대가는 결과적 일관성이다. 팔로우 직후 게시물이 타임라인에 늦게 뜰 수 있는데, 그 지연은
// 이벤트 전파 시간(수십 ms)이라 실사용에서 문제가 되지 않는다.

import (
	"time"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
	"github.com/google/uuid"
)

type FollowEdge struct {
	ent.Schema
}

func (FollowEdge) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entsql.Annotation{Schema: "feed", Table: "follow_edge"},
	}
}

func (FollowEdge) Fields() []ent.Field {
	return []ent.Field{
		field.UUID("id", uuid.UUID{}).Default(uuid.New),
		field.UUID("follower_id", uuid.UUID{}),
		field.UUID("followee_id", uuid.UUID{}),
		field.Time("created_at").Default(time.Now).Immutable(),
	}
}

func (FollowEdge) Indexes() []ent.Index {
	return []ent.Index{
		// 팬아웃 질의: "이 작성자를 팔로우하는 사람들". 없으면 게시마다 전체 스캔이다.
		index.Fields("followee_id"),
		// 언팔로우 시 해당 작성자의 글만 걷어내기 위해 필요하다.
		index.Fields("follower_id"),
		// 멱등성. 같은 이벤트가 두 번 도착해도 엣지가 하나만 남는다.
		index.Fields("follower_id", "followee_id").Unique(),
	}
}
