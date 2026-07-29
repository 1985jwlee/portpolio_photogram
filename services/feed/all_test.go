package main

// 순수 함수 유닛 테스트. DB·Redis·브로커가 필요한 것은 통합 테스트 영역이며 CI 에서 돌린다.

import (
	"testing"
	"time"

	pb "github.com/photogram/contracts/gen/go/photogram/v1"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func TestDecide(t *testing.T) {
	const threshold = 5000

	cases := []struct {
		name          string
		followerCount int
		want          string
	}{
		{"팔로워 없음", 0, StrategyPush},
		{"평범한 계정", 200, StrategyPush},
		{"임계 바로 아래", threshold - 1, StrategyPush},
		// 경계는 포함이다 — 임계와 같으면 아직 push.
		{"임계와 같음", threshold, StrategyPush},
		{"임계 바로 위", threshold + 1, StrategyPull},
		{"인플루언서", 1_000_000, StrategyPull},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := Decide(c.followerCount, threshold)
			if got.Strategy != c.want {
				t.Errorf("Decide(%d) = %s, want %s", c.followerCount, got.Strategy, c.want)
			}
			if got.FollowerCount != c.followerCount {
				t.Errorf("팔로워 수가 판정에 실려오지 않았다: %d", got.FollowerCount)
			}
			if got.Reason == "" {
				// 사유가 없으면 운영 중에 "왜 이 게시물이 타임라인에 없나" 를 로그로 추적할 수 없다.
				t.Error("판정 사유가 비어 있다")
			}
		})
	}
}

func TestDecideThresholdIsConfigurable(t *testing.T) {
	// 임계값이 코드에 박혀 있으면 재배포 없이 조정할 수 없다. 워크로드마다 손익분기가 다르다.
	if Decide(100, 50).Strategy != StrategyPull {
		t.Error("낮은 임계에서 pull 로 가지 않았다")
	}
	if Decide(100, 200).Strategy != StrategyPush {
		t.Error("높은 임계에서 push 로 가지 않았다")
	}
}

func TestVisibilityName(t *testing.T) {
	cases := map[pb.Visibility]string{
		pb.Visibility_VISIBILITY_PUBLIC:    "PUBLIC",
		pb.Visibility_VISIBILITY_FOLLOWERS: "FOLLOWERS",
		pb.Visibility_VISIBILITY_PRIVATE:   "PRIVATE",
		// 미지정은 PUBLIC 으로 본다. 구버전 프로듀서가 필드를 안 채웠을 때 게시물이
		// 아무에게도 안 보이는 것보다, 작성자 의도(대부분 공개)에 가까운 쪽이 낫다.
		pb.Visibility_VISIBILITY_UNSPECIFIED: "PUBLIC",
	}
	for input, want := range cases {
		if got := visibilityName(input); got != want {
			t.Errorf("visibilityName(%v) = %s, want %s", input, got, want)
		}
	}
}

func TestResolveTopic(t *testing.T) {
	if got := ResolveTopic(TopicPostCreated, "production"); got != "photogram.post.created" {
		t.Errorf("운영에 접미사가 붙었다: %s", got)
	}
	if got := ResolveTopic(TopicPostCreated, "development"); got != "photogram.post.created.dev" {
		t.Errorf("개발 접미사가 없다: %s", got)
	}
}

func TestRedisKeyPrefixMatchesApi(t *testing.T) {
	// api 의 RedisSchema 와 같은 규칙이어야 한다. 다르면 여기서 쓰는 타임라인 키와
	// api 가 읽는 키가 갈려서 캐시가 영원히 비어 보인다 — 에러 없이 느려지기만 한다.
	prod := &Config{AppEnv: "production"}
	dev := &Config{AppEnv: "development"}

	if prod.RedisKeyPrefix() != "photogram" {
		t.Errorf("운영 접두사가 api 와 다르다: %s", prod.RedisKeyPrefix())
	}
	if dev.RedisKeyPrefix() != "photogram.dev" {
		t.Errorf("개발 접두사가 api 와 다르다: %s", dev.RedisKeyPrefix())
	}
}

func TestVersionGate(t *testing.T) {
	current := &pb.EventEnvelope{Meta: &pb.EventMeta{EventId: "x", Version: SchemaVersion}}
	if !IsSupportedVersion(current) {
		t.Error("현재 버전이 거부됐다")
	}
	// protobuf 는 모르는 필드를 조용히 무시하므로, 이 게이트가 없으면 신버전 메시지가
	// "일부 필드가 빈" 정상 메시지처럼 처리된다.
	future := &pb.EventEnvelope{Meta: &pb.EventMeta{EventId: "x", Version: SchemaVersion + 1}}
	if IsSupportedVersion(future) {
		t.Error("상위 버전이 통과했다")
	}
}

func TestEnvelopeRoundTrip(t *testing.T) {
	created := time.Date(2026, 7, 28, 5, 11, 3, 0, time.UTC)

	envelope := NewEnvelope("trace-feed")
	envelope.Payload = &pb.EventEnvelope_PostCreated{
		PostCreated: &pb.PostCreated{
			PostId:     "0192f3c1-0000-7000-8000-000000000001",
			AuthorId:   "0192f3c1-0000-7000-8000-000000000002",
			Visibility: pb.Visibility_VISIBILITY_FOLLOWERS,
			MediaIds:   []string{"m1", "m2"},
			CreatedAt:  timestamppb.New(created),
		},
	}

	data, err := Encode(envelope)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := Decode(data)
	if err != nil {
		t.Fatal(err)
	}

	p := decoded.GetPostCreated()
	if p == nil {
		t.Fatal("oneof 페이로드가 유실됐다")
	}
	if p.GetVisibility() != pb.Visibility_VISIBILITY_FOLLOWERS {
		t.Error("가시성이 유실됐다 — 비공개 게시물이 공개로 팬아웃될 수 있다")
	}
	// 배열 순서는 캐러셀 표시 순서다.
	if len(p.GetMediaIds()) != 2 || p.GetMediaIds()[0] != "m1" {
		t.Error("mediaIds 순서가 깨졌다")
	}
	if !p.GetCreatedAt().AsTime().Equal(created) {
		t.Error("생성 시각이 유실됐다 — 타임라인 정렬 키다")
	}
	if decoded.GetMeta().GetTraceId() != "trace-feed" {
		t.Error("traceId 가 유실됐다 — 분산 추적이 끊긴다")
	}
}

func TestDecodeRejectsGarbage(t *testing.T) {
	if _, err := Decode([]byte{0xff, 0xff, 0xff, 0xff}); err == nil {
		t.Error("쓰레기 바이트가 통과했다")
	}
	if _, err := Decode(nil); err == nil {
		t.Error("event_id 없는 봉투가 통과했다")
	}
}
