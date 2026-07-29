package main

// 순수 함수 유닛 테스트. 브로커·DB·오브젝트 스토리지가 필요한 것은 통합 테스트 영역이며
// CI 에서 돌린다 — 인프라를 요구하는 유닛 스위트는 결국 아무도 돌리지 않게 된다.

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"testing"

	pb "github.com/photogram/contracts/gen/go/photogram/v1"
)

func TestResolveTopic(t *testing.T) {
	if got := ResolveTopic(TopicMediaUploaded, "production"); got != "photogram.media.uploaded" {
		t.Errorf("운영에 접미사가 붙었다: %s", got)
	}
	if got := ResolveTopic(TopicMediaUploaded, "development"); got != "photogram.media.uploaded.dev" {
		t.Errorf("개발 접미사가 없다: %s", got)
	}
	// 알 수 없는 환경은 개발로 떨어뜨린다. 오타 난 APP_ENV 가 운영 토픽을 건드리는 것보다
	// 개발 토픽으로 가는 편이 안전하다.
	if got := ResolveTopic(TopicMediaUploaded, "staging"); got != "photogram.media.uploaded.dev" {
		t.Errorf("알 수 없는 환경이 운영으로 갔다: %s", got)
	}
}

func TestStripSuffix(t *testing.T) {
	if got := StripSuffix("photogram.media.uploaded.dev"); got != "photogram.media.uploaded" {
		t.Errorf("got %s", got)
	}
	// 멱등해야 한다 — 운영 토픽에 두 번 적용해도 잘리면 안 된다.
	if got := StripSuffix(StripSuffix("photogram.media.uploaded")); got != "photogram.media.uploaded" {
		t.Errorf("got %s", got)
	}
}

func TestFitWithin(t *testing.T) {
	cases := []struct {
		name          string
		w, h, maxEdge int
		wantW, wantH  int
	}{
		{"가로 이미지 축소", 4000, 3000, 1000, 1000, 750},
		{"세로 이미지 축소", 3000, 4000, 1000, 750, 1000},
		{"정사각형", 2000, 2000, 500, 500, 500},
		// 확대하지 않는다. 업스케일은 화질을 개선하지 않고 파일만 키운다.
		{"원본이 더 작으면 그대로", 200, 150, 1000, 200, 150},
		{"한 변만 작아도 그대로", 1000, 100, 1000, 1000, 100},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			w, h := fitWithin(c.w, c.h, c.maxEdge)
			if w != c.wantW || h != c.wantH {
				t.Errorf("fitWithin(%d,%d,%d) = %dx%d, want %dx%d",
					c.w, c.h, c.maxEdge, w, h, c.wantW, c.wantH)
			}
		})
	}
}

func TestFitWithinNeverReturnsZero(t *testing.T) {
	// 극단적 종횡비에서 정수 나눗셈이 0 을 만들면 image.Rect 가 빈 이미지가 되고
	// 인코딩이 조용히 0바이트를 낸다.
	w, h := fitWithin(10000, 3, 320)
	if w < 1 || h < 1 {
		t.Errorf("0 이하 크기: %dx%d", w, h)
	}
}

// 테스트용 단색 JPEG 을 만든다.
func makeJPEG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 128, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestDecodeSource(t *testing.T) {
	data := makeJPEG(t, 800, 600)

	t.Run("정상 디코드", func(t *testing.T) {
		src, err := DecodeSource(bytes.NewReader(data), 10<<20)
		if err != nil {
			t.Fatal(err)
		}
		if src.Width != 800 || src.Height != 600 {
			t.Errorf("해상도가 다르다: %dx%d", src.Width, src.Height)
		}
	})

	t.Run("크기 상한을 디코드 전에 적용한다", func(t *testing.T) {
		// 디코드 후에 검사하면 압축 폭탄이 이미 메모리를 다 먹은 뒤가 된다.
		_, err := DecodeSource(bytes.NewReader(data), 10)
		if err == nil {
			t.Error("상한 초과가 통과했다")
		}
	})

	t.Run("이미지가 아니면 거부", func(t *testing.T) {
		_, err := DecodeSource(bytes.NewReader([]byte("not an image at all")), 10<<20)
		if err == nil {
			t.Error("비이미지가 통과했다")
		}
	})
}

func TestRenderVariants(t *testing.T) {
	t.Run("큰 원본은 전 규격을 만든다", func(t *testing.T) {
		src, err := DecodeSource(bytes.NewReader(makeJPEG(t, 3000, 2000)), 20<<20)
		if err != nil {
			t.Fatal(err)
		}
		variants, err := RenderVariants(src, VariantSpecs)
		if err != nil {
			t.Fatal(err)
		}
		if len(variants) != len(VariantSpecs) {
			t.Errorf("규격 %d 개 중 %d 개만 생성됨", len(VariantSpecs), len(variants))
		}
		for _, v := range variants {
			if v.Bytes == 0 || len(v.Data) == 0 {
				t.Errorf("%s 가 비어 있다", v.Kind)
			}
			if v.Width > 1920 || v.Height > 1920 {
				t.Errorf("%s 가 최대 변을 넘었다: %dx%d", v.Kind, v.Width, v.Height)
			}
		}
	})

	t.Run("작은 원본은 큰 규격을 건너뛴다", func(t *testing.T) {
		// 업스케일 금지. 400px 원본에 1920px 변형본을 만들면 같은 정보를 담은 큰 파일만 는다.
		src, err := DecodeSource(bytes.NewReader(makeJPEG(t, 400, 300)), 20<<20)
		if err != nil {
			t.Fatal(err)
		}
		variants, err := RenderVariants(src, VariantSpecs)
		if err != nil {
			t.Fatal(err)
		}
		kinds := map[string]bool{}
		for _, v := range variants {
			kinds[v.Kind] = true
		}
		if kinds["LARGE"] || kinds["MEDIUM"] {
			t.Errorf("원본(400px)보다 큰 규격이 생성됐다: %v", kinds)
		}
		// THUMB 은 예외 — UI 가 항상 존재를 가정한다.
		if !kinds["THUMB"] {
			t.Error("THUMB 이 없다 — UI 가 깨진다")
		}
	})

	t.Run("종횡비를 유지한다", func(t *testing.T) {
		src, err := DecodeSource(bytes.NewReader(makeJPEG(t, 2000, 1000)), 20<<20)
		if err != nil {
			t.Fatal(err)
		}
		variants, err := RenderVariants(src, VariantSpecs)
		if err != nil {
			t.Fatal(err)
		}
		for _, v := range variants {
			ratio := float64(v.Width) / float64(v.Height)
			if ratio < 1.9 || ratio > 2.1 {
				t.Errorf("%s 종횡비가 깨졌다: %dx%d", v.Kind, v.Width, v.Height)
			}
		}
	})
}

func TestVariantObjectKey(t *testing.T) {
	key := VariantObjectKey("owner-1", "media-1", "THUMB", "2026/07/28")
	want := "media/2026/07/28/owner-1/media-1/THUMB.jpg"
	if key != want {
		t.Errorf("got %s, want %s", key, want)
	}
	// 날짜 파티셔닝이 유지되어야 한다. 평평한 키 공간은 수백만 오브젝트에서 수명주기
	// 규칙과 프리픽스 나열을 사실상 불가능하게 만든다.
	if !bytes.HasPrefix([]byte(key), []byte("media/2026/07/28/")) {
		t.Error("날짜 파티션 프리픽스가 없다")
	}
}

func TestVersionGate(t *testing.T) {
	t.Run("같거나 낮은 버전은 처리한다", func(t *testing.T) {
		e := &pb.EventEnvelope{Meta: &pb.EventMeta{EventId: "x", Version: SchemaVersion}}
		if !IsSupportedVersion(e) {
			t.Error("현재 버전이 거부됐다")
		}
	})
	t.Run("상위 버전은 거부한다", func(t *testing.T) {
		// protobuf 는 모르는 필드를 조용히 무시하므로, 이 게이트가 없으면 신버전 메시지가
		// "일부 필드가 빈" 정상 메시지처럼 처리된다.
		e := &pb.EventEnvelope{Meta: &pb.EventMeta{EventId: "x", Version: SchemaVersion + 1}}
		if IsSupportedVersion(e) {
			t.Error("상위 버전이 통과했다")
		}
	})
}

func TestEnvelopeRoundTrip(t *testing.T) {
	envelope := NewEnvelope("trace-1")
	envelope.Payload = &pb.EventEnvelope_MediaProcessed{
		MediaProcessed: &pb.MediaProcessed{
			MediaId: "m1", OwnerId: "o1",
			Status: pb.MediaProcessed_MEDIA_STATUS_READY,
			Variants: []*pb.MediaVariant{
				{Kind: pb.MediaVariantKind_MEDIA_VARIANT_KIND_THUMB, ObjectKey: "k", Width: 320, Height: 240},
			},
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

	if decoded.GetMeta().GetTraceId() != "trace-1" {
		t.Error("traceId 가 유실됐다 — 분산 추적이 끊긴다")
	}
	if decoded.GetMediaProcessed().GetMediaId() != "m1" {
		t.Error("페이로드가 유실됐다")
	}
	// eventId 는 UUIDv7 이어야 한다. v4 를 쓰면 컨슈머측 중복제거 테이블의 인덱스가 파편화된다.
	if len(decoded.GetMeta().GetEventId()) != 36 || decoded.GetMeta().GetEventId()[14] != '7' {
		t.Errorf("eventId 가 UUIDv7 이 아니다: %s", decoded.GetMeta().GetEventId())
	}
}

func TestDecodeRejectsGarbage(t *testing.T) {
	// 디코드 실패는 panic 이 아니라 에러여야 한다 — 호출부가 DLQ 로 보내야 하기 때문이다.
	if _, err := Decode([]byte{0xff, 0xff, 0xff, 0xff}); err == nil {
		t.Error("쓰레기 바이트가 통과했다")
	}
	// 빈 메시지는 파싱은 되지만 event_id 가 없다.
	if _, err := Decode(nil); err == nil {
		t.Error("event_id 없는 봉투가 통과했다")
	}
}

func TestTruncate(t *testing.T) {
	if got := truncate("abcdef", 3); got != "abc…" {
		t.Errorf("got %q", got)
	}
	if got := truncate("ab", 5); got != "ab" {
		t.Errorf("짧은 문자열이 변형됐다: %q", got)
	}
	// 한글은 룬 단위로 잘라야 한다. 바이트로 자르면 글자가 깨진다.
	if got := truncate("가나다라마", 3); got != "가나다…" {
		t.Errorf("멀티바이트 절단 실패: %q", got)
	}
}
