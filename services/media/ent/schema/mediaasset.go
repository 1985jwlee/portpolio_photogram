package schema

// media-service 가 단독 소유하는 `media` 스키마.
//
// api 의 core.post_media_data 가 media_id 를 참조하지만 FK 는 없다 — 서로 다른 서비스가
// 소유한 다른 스키마라 FK 를 걸면 배포·마이그레이션 순서가 묶인다. 정합성은 이벤트로 맞춘다.

import (
	"time"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
	"github.com/google/uuid"
)

type MediaAsset struct {
	ent.Schema
}

func (MediaAsset) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entsql.Annotation{Schema: "media", Table: "media_asset"},
	}
}

func (MediaAsset) Fields() []ent.Field {
	return []ent.Field{
		// api 가 발급한 media_id 를 그대로 PK 로 쓴다. 서비스마다 다른 id 를 만들면
		// 이벤트에 두 개의 식별자가 실려야 하고, 어느 쪽이 정본인지 매번 헷갈린다.
		field.UUID("id", uuid.UUID{}),
		field.UUID("owner_id", uuid.UUID{}),

		field.Enum("status").
			Values("PENDING", "PROCESSING", "READY", "FAILED").
			Default("PENDING"),

		field.String("original_object_key").MaxLen(512),
		field.String("mime_type").MaxLen(64),
		field.Int64("bytes"),

		// 원본 해상도. 업스케일 방지 판정에 쓴다.
		field.Int("width").Optional().Nillable(),
		field.Int("height").Optional().Nillable(),

		// 실패는 결과이지 부재가 아니다. 사유를 남기지 않으면 게시물이 왜 PENDING_MEDIA 에
		// 머무는지 사후에 알 수 없다.
		field.Text("failure_reason").Optional().Nillable(),

		field.Int("attempts").Default(0),
		field.Time("created_at").Default(time.Now).Immutable(),
		field.Time("updated_at").Default(time.Now).UpdateDefault(time.Now),
	}
}

func (MediaAsset) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("variants", MediaVariant.Type),
	}
}

func (MediaAsset) Indexes() []ent.Index {
	return []ent.Index{
		// 재처리 스윕: 오래 PENDING/PROCESSING 에 머문 자산 찾기.
		index.Fields("status", "created_at"),
		index.Fields("owner_id"),
	}
}
