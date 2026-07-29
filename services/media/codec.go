package main

// 이벤트 봉투 인코딩/디코딩.
//
// 생성 코드는 별도 모듈(contracts/gen/go)이며 replace 로 연결된다. 계약이 바뀌면 재생성 후
// 곧바로 컴파일 오류로 드러난다.

import (
	"fmt"
	"time"

	"github.com/google/uuid"
	pb "github.com/photogram/contracts/gen/go/photogram/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

// SchemaVersion 은 이 프로듀서가 내보내는 페이로드 버전이다. 파괴적 변경 시에만 올린다.
const SchemaVersion = 1

const serviceName = "media-service"

// NewEnvelope 은 메타를 채운 봉투를 만든다.
//
// eventId 는 UUIDv7 이다 — 컨슈머측 중복제거 테이블의 PK 로 쓰이므로 시간순 정렬이 필요하다.
// v4 를 쓰면 그 인덱스가 파편화되어 테이블이 커질수록 조회가 나빠진다.
func NewEnvelope(traceID string) *pb.EventEnvelope {
	id, err := uuid.NewV7()
	if err != nil {
		// v7 생성 실패는 엔트로피 고갈 정도인데, 그 상황이면 v4 도 못 만든다.
		// 여기서 죽는 대신 v4 로 떨어뜨리면 컨슈머가 조용히 폐기하므로 명시적으로 실패시킨다.
		panic(fmt.Sprintf("UUIDv7 생성 실패: %v", err))
	}
	return &pb.EventEnvelope{
		Meta: &pb.EventMeta{
			EventId:    id.String(),
			OccurredAt: timestamppb.New(time.Now().UTC()),
			Producer:   serviceName,
			TraceId:    traceID,
			Version:    SchemaVersion,
		},
	}
}

func Encode(envelope *pb.EventEnvelope) ([]byte, error) {
	return proto.Marshal(envelope)
}

// Decode 는 실패 시 에러를 돌려준다. 호출부가 DLQ 로 보내야 하므로 panic 하지 않는다.
func Decode(data []byte) (*pb.EventEnvelope, error) {
	var envelope pb.EventEnvelope
	if err := proto.Unmarshal(data, &envelope); err != nil {
		return nil, fmt.Errorf("봉투 디코드 실패: %w", err)
	}
	if envelope.GetMeta().GetEventId() == "" {
		return nil, fmt.Errorf("봉투에 event_id 가 없다")
	}
	return &envelope, nil
}

// IsSupportedVersion 은 상위 버전 메시지를 걸러낸다.
//
// protobuf 는 모르는 필드를 조용히 무시하므로, 신버전 메시지를 구버전 코드가 받아도
// 에러 없이 "일부 필드가 빈" 것처럼 보인다. 잘못 해석하는 것보다 DLQ 에 쌓아두고
// 알아채는 편이 낫다.
func IsSupportedVersion(envelope *pb.EventEnvelope) bool {
	return envelope.GetMeta().GetVersion() <= SchemaVersion
}
