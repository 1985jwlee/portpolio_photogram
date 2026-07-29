package schema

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

type MediaVariant struct {
	ent.Schema
}

func (MediaVariant) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entsql.Annotation{Schema: "media", Table: "media_variant"},
	}
}

func (MediaVariant) Fields() []ent.Field {
	return []ent.Field{
		field.UUID("id", uuid.UUID{}).Default(uuid.New),
		field.Enum("kind").Values("THUMB", "SMALL", "MEDIUM", "LARGE"),
		field.String("object_key").MaxLen(512),
		field.Int("width"),
		field.Int("height"),
		field.Int64("bytes"),
		field.Time("created_at").Default(time.Now).Immutable(),
	}
}

func (MediaVariant) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("asset", MediaAsset.Type).
			Ref("variants").
			Unique().
			Required(),
	}
}

func (MediaVariant) Indexes() []ent.Index {
	return []ent.Index{
		// (자산, 종류) 는 유일하다. 재처리가 중복 변형본을 만들면 오브젝트 스토리지에
		// 고아 키가 쌓이고, api 가 어느 URL 을 쓸지 알 수 없게 된다.
		index.Fields("kind").Edges("asset").Unique(),
		// 오브젝트 키로 역방향 조회 — 고아 정리 스윕에 쓴다.
		index.Fields("object_key").Unique(),
	}
}
