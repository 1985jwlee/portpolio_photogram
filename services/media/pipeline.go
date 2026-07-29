package main

// 파생본 생성.
//
// 원본을 받아 규격별로 축소하고 JPEG 로 인코딩한다. 인스타그램류 서비스에서 원본을 그대로
// 내려주면 모바일 데이터 사용량과 렌더 시간이 그대로 사용자 비용이 된다.

import (
	"bytes"
	"fmt"
	"image"
	_ "image/gif" // 디코더 등록만 — GIF 는 첫 프레임만 쓴다
	"image/jpeg"
	_ "image/png"
	"io"

	"golang.org/x/image/draw"
)

type SourceImage struct {
	Image  image.Image
	Width  int
	Height int
}

type RenderedVariant struct {
	Kind   string
	Data   []byte
	Width  int
	Height int
	Bytes  int64
}

// DecodeSource 는 원본을 디코드한다.
//
// 크기 상한을 바이트 단위로 먼저 건다. 디코드 후에 검사하면 압축 폭탄(작은 파일이 거대한
// 비트맵으로 펼쳐지는 이미지)이 이미 메모리를 다 먹은 뒤가 된다.
func DecodeSource(r io.Reader, maxBytes int64) (*SourceImage, error) {
	limited := io.LimitReader(r, maxBytes+1)
	raw, err := io.ReadAll(limited)
	if err != nil {
		return nil, fmt.Errorf("원본 읽기 실패: %w", err)
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("원본이 상한(%d바이트)을 초과한다", maxBytes)
	}

	// 헤더만 먼저 읽어 해상도를 확인한다. 픽셀 수가 과도하면 디코드 자체를 하지 않는다.
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("이미지 헤더 디코드 실패: %w", err)
	}
	const maxPixels = 50_000_000 // 약 50MP
	if int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return nil, fmt.Errorf("해상도가 과도하다 (%dx%d)", cfg.Width, cfg.Height)
	}

	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("이미지 디코드 실패: %w", err)
	}
	bounds := img.Bounds()
	return &SourceImage{Image: img, Width: bounds.Dx(), Height: bounds.Dy()}, nil
}

// RenderVariants 는 규격별 파생본을 만든다.
//
// 원본보다 큰 규격은 건너뛴다. 업스케일은 화질을 개선하지 않으면서 저장 비용과 전송량만
// 늘린다 — 320px 원본에 1920px 변형본을 만들면 4배 큰 파일이 같은 정보를 담는다.
func RenderVariants(src *SourceImage, specs []VariantSpec) ([]RenderedVariant, error) {
	if src == nil || src.Width == 0 || src.Height == 0 {
		return nil, fmt.Errorf("원본 이미지가 비어 있다")
	}

	out := make([]RenderedVariant, 0, len(specs))
	longestEdge := src.Width
	if src.Height > longestEdge {
		longestEdge = src.Height
	}

	for _, spec := range specs {
		if spec.MaxEdge > longestEdge && spec.Kind != "THUMB" {
			// THUMB 은 예외 — UI 가 항상 존재를 가정하므로 작은 원본이어도 만든다.
			// 나머지는 원본보다 크면 생략한다.
			continue
		}

		w, h := fitWithin(src.Width, src.Height, spec.MaxEdge)
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		// CatmullRom — 축소 시 선명도가 유지된다. NearestNeighbor 는 계단 현상이,
		// ApproxBiLinear 는 뭉개짐이 눈에 띈다.
		draw.CatmullRom.Scale(dst, dst.Bounds(), src.Image, src.Image.Bounds(), draw.Over, nil)

		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: spec.Quality}); err != nil {
			return nil, fmt.Errorf("%s 인코드 실패: %w", spec.Kind, err)
		}

		out = append(out, RenderedVariant{
			Kind:   spec.Kind,
			Data:   buf.Bytes(),
			Width:  w,
			Height: h,
			Bytes:  int64(buf.Len()),
		})
	}

	if len(out) == 0 {
		return nil, fmt.Errorf("생성된 파생본이 없다")
	}
	return out, nil
}

// fitWithin 은 종횡비를 유지하며 긴 변을 maxEdge 에 맞춘다.
//
// 원본이 이미 더 작으면 그대로 둔다 — 확대하지 않는다.
func fitWithin(width, height, maxEdge int) (int, int) {
	if width <= maxEdge && height <= maxEdge {
		return width, height
	}
	if width >= height {
		h := height * maxEdge / width
		if h < 1 {
			h = 1
		}
		return maxEdge, h
	}
	w := width * maxEdge / height
	if w < 1 {
		w = 1
	}
	return w, maxEdge
}

// VariantObjectKey 는 파생본의 오브젝트 키를 만든다.
//
// 날짜로 파티셔닝한다. 평평한 키 공간은 수백만 오브젝트가 쌓이면 수명주기 규칙과 프리픽스
// 나열이 사실상 불가능해진다.
func VariantObjectKey(ownerID, mediaID, kind string, createdAtYMD string) string {
	return fmt.Sprintf("media/%s/%s/%s/%s.jpg", createdAtYMD, ownerID, mediaID, kind)
}
