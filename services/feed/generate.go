package main

// Ent 코드 생성. 산출물은 커밋한다 — 빌드가 codegen 도구 설치에 의존하지 않게 한다.
//
// sql/upsert 를 켠다. Kafka 는 at-least-once 라 같은 이벤트가 두 번 도착하며, 업서트 없이는
// 조회 후 삽입이 되고 그 경합이 그대로 중복 타임라인 항목이 된다.
//go:generate go run -mod=mod entgo.io/ent/cmd/ent generate --feature sql/upsert ./ent/schema
