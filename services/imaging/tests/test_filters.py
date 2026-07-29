"""필터 순수 함수 검증.

색 변환은 경계에서 틀리기 쉽고, 틀려도 "조금 이상한 사진" 으로 보여 발견이 늦다.
uint8 오버플로처럼 눈에 띄는 실패로 이어지는 경우를 특히 고정한다.
"""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from modules.filters import (
    FilterPreset,
    adjust_brightness_contrast,
    adjust_saturation,
    adjust_warmth,
    apply_preset,
    apply_vignette,
    auto_enhance,
    decode_image,
    encode_jpeg,
)


@pytest.fixture
def sample() -> np.ndarray:
    """중간 밝기 그라데이션. 경계값이 아니라 일반적인 입력이다."""
    image = np.zeros((64, 64, 3), dtype=np.uint8)
    for y in range(64):
        image[y, :, :] = 60 + y * 2
    return image


@pytest.fixture
def bright() -> np.ndarray:
    """거의 흰색. 밝기를 더 올리면 오버플로가 나는 조건이다."""
    return np.full((32, 32, 3), 250, dtype=np.uint8)


@pytest.fixture
def dark() -> np.ndarray:
    return np.full((32, 32, 3), 5, dtype=np.uint8)


def test_밝기_증가가_오버플로하지_않는다(bright: np.ndarray) -> None:
    # uint8 로 누적하면 255 를 넘는 순간 0 으로 감겨 밝은 부분이 검게 뒤집힌다.
    result = adjust_brightness_contrast(bright, brightness=0.9, contrast=0.0)
    assert result.dtype == np.uint8
    assert result.min() >= 250, "밝기를 올렸는데 어두워진 픽셀이 있다 — 오버플로 의심"
    assert result.max() <= 255


def test_밝기_감소가_언더플로하지_않는다(dark: np.ndarray) -> None:
    result = adjust_brightness_contrast(dark, brightness=-0.9, contrast=0.0)
    assert result.min() >= 0
    assert result.max() <= 5, "밝기를 내렸는데 밝아진 픽셀이 있다 — 언더플로 의심"


def test_대비_조정이_평균을_크게_바꾸지_않는다(sample: np.ndarray) -> None:
    raised = adjust_brightness_contrast(sample, brightness=0.0, contrast=0.5)
    # 대비는 분산을 키우는 연산이다. 표준편차가 늘지 않으면 동작하지 않은 것이다.
    assert raised.std() > sample.std()


def test_채도_최저는_회색조에_가깝다(sample: np.ndarray) -> None:
    result = adjust_saturation(sample, -1.0)
    hsv = cv2.cvtColor(result, cv2.COLOR_BGR2HSV)
    assert hsv[:, :, 1].max() <= 2, "채도를 0으로 내렸는데 색이 남아 있다"


def test_색온도_양수는_빨강을_올리고_파랑을_내린다(sample: np.ndarray) -> None:
    warm = adjust_warmth(sample, 0.5)
    # BGR 이므로 index 2 가 R, index 0 이 B. 순서를 착각하면 정반대 결과가 나오는데
    # 사진만 봐서는 알아채기 어렵다.
    assert warm[:, :, 2].mean() > sample[:, :, 2].mean()
    assert warm[:, :, 0].mean() < sample[:, :, 0].mean()


def test_색온도_음수는_반대로_동작한다(sample: np.ndarray) -> None:
    cool = adjust_warmth(sample, -0.5)
    assert cool[:, :, 2].mean() < sample[:, :, 2].mean()
    assert cool[:, :, 0].mean() > sample[:, :, 0].mean()


def test_비네팅_0이면_원본을_그대로_돌려준다(sample: np.ndarray) -> None:
    assert np.array_equal(apply_vignette(sample, 0.0), sample)


def test_비네팅은_가장자리를_중심보다_어둡게_한다(sample: np.ndarray) -> None:
    result = apply_vignette(np.full((64, 64, 3), 200, dtype=np.uint8), 0.8)
    centre = result[32, 32].mean()
    corner = result[0, 0].mean()
    assert corner < centre, "비네팅이 가장자리를 어둡게 하지 않았다"


def test_자동보정은_형태와_타입을_보존한다(sample: np.ndarray) -> None:
    result = auto_enhance(sample)
    assert result.shape == sample.shape
    assert result.dtype == np.uint8


@pytest.mark.parametrize("preset", list(FilterPreset))
def test_모든_프리셋이_3채널_uint8을_돌려준다(sample: np.ndarray, preset: FilterPreset) -> None:
    # MONO 가 1채널을 돌려주면 이후 저장 경로가 채널 수로 갈린다.
    result = apply_preset(sample, preset)
    assert result.shape == sample.shape, f"{preset} 이 형태를 바꿨다"
    assert result.dtype == np.uint8


def test_MONO는_모든_채널이_같다(sample: np.ndarray) -> None:
    result = apply_preset(sample, FilterPreset.MONO)
    assert np.array_equal(result[:, :, 0], result[:, :, 1])
    assert np.array_equal(result[:, :, 1], result[:, :, 2])


def test_NONE은_원본을_그대로_돌려준다(sample: np.ndarray) -> None:
    assert np.array_equal(apply_preset(sample, FilterPreset.NONE), sample)


def test_VIVID는_채도를_올린다(sample: np.ndarray) -> None:
    # 무채색 입력으로는 채도 변화를 볼 수 없으므로 유색 입력을 쓴다.
    coloured = np.zeros((32, 32, 3), dtype=np.uint8)
    coloured[:, :] = (60, 120, 180)

    result = apply_preset(coloured, FilterPreset.VIVID)
    before = cv2.cvtColor(coloured, cv2.COLOR_BGR2HSV)[:, :, 1].mean()
    after = cv2.cvtColor(result, cv2.COLOR_BGR2HSV)[:, :, 1].mean()
    assert after > before


# ------------------------------------------------------------------ 입출력


def test_디코드는_크기_상한을_먼저_적용한다(sample: np.ndarray) -> None:
    data = encode_jpeg(sample)
    # 디코드 후에 검사하면 압축 폭탄이 이미 메모리를 다 먹은 뒤다.
    with pytest.raises(ValueError, match="상한"):
        decode_image(data, max_bytes=10)


def test_이미지가_아니면_거부한다() -> None:
    with pytest.raises(ValueError, match="디코드"):
        decode_image(b"definitely not an image", max_bytes=1 << 20)


def test_인코드_디코드_왕복(sample: np.ndarray) -> None:
    restored = decode_image(encode_jpeg(sample, quality=95), max_bytes=1 << 20)
    assert restored.shape == sample.shape
    # JPEG 은 손실 압축이라 정확히 같지 않다. 평균 오차가 작은지만 본다.
    assert np.abs(restored.astype(int) - sample.astype(int)).mean() < 5
