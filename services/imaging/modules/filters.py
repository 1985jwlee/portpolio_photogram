"""OpenCV 필터·보정.

순수 함수로 분리했다. numpy 배열을 받아 numpy 배열을 돌려주므로 Kafka·스토리지 없이
테스트할 수 있고, 그 결과 가장 검증하기 어려운 부분(색 변환의 경계값)이 실제로 검증된다.

모든 함수는 BGR uint8 배열을 전제한다 — OpenCV 의 기본 채널 순서다. RGB 로 착각하면
빨강과 파랑이 뒤바뀌는데, 눈에 띄지 않는 필터에서는 한참 뒤에 발견된다.
"""

from __future__ import annotations

from enum import StrEnum

import cv2
import numpy as np


class FilterPreset(StrEnum):
    """필터 프리셋. contracts 의 FilterPreset enum 과 이름이 일치해야 한다."""

    NONE = "NONE"
    CLARITY = "CLARITY"
    WARM = "WARM"
    COOL = "COOL"
    MONO = "MONO"
    FADE = "FADE"
    VIVID = "VIVID"


def _clip_uint8(array: np.ndarray) -> np.ndarray:
    """0~255 로 자르고 uint8 로 되돌린다.

    중간 계산은 float 로 한다. uint8 로 누적하면 255 를 넘는 순간 0 으로 감기고(wrap),
    밝은 부분이 검게 뒤집힌 이미지가 나온다.
    """
    return np.clip(array, 0, 255).astype(np.uint8)


def adjust_brightness_contrast(image: np.ndarray, brightness: float, contrast: float) -> np.ndarray:
    """밝기·대비 조정. 둘 다 -1.0 ~ 1.0."""
    alpha = 1.0 + max(-1.0, min(1.0, contrast))
    beta = max(-1.0, min(1.0, brightness)) * 127.0
    return _clip_uint8(image.astype(np.float32) * alpha + beta)


def adjust_saturation(image: np.ndarray, saturation: float) -> np.ndarray:
    """채도 조정. -1.0(흑백) ~ 1.0(2배)."""
    factor = 1.0 + max(-1.0, min(1.0, saturation))
    hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV).astype(np.float32)
    hsv[:, :, 1] = np.clip(hsv[:, :, 1] * factor, 0, 255)
    return cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)


def adjust_warmth(image: np.ndarray, warmth: float) -> np.ndarray:
    """색온도 조정. 양수는 따뜻하게(빨강↑ 파랑↓), 음수는 차갑게."""
    amount = max(-1.0, min(1.0, warmth)) * 30.0
    result = image.astype(np.float32)
    result[:, :, 2] += amount   # R (BGR 이므로 index 2)
    result[:, :, 0] -= amount   # B
    return _clip_uint8(result)


def apply_vignette(image: np.ndarray, strength: float) -> np.ndarray:
    """비네팅. 0.0(없음) ~ 1.0(강함)."""
    amount = max(0.0, min(1.0, strength))
    if amount == 0.0:
        return image

    height, width = image.shape[:2]
    # 가우시안 커널로 중심이 밝은 마스크를 만든다. sigma 를 변의 절반 근처로 두면
    # 자연스러운 감쇠가 나온다.
    kernel_x = cv2.getGaussianKernel(width, width / 2)
    kernel_y = cv2.getGaussianKernel(height, height / 2)
    mask = kernel_y @ kernel_x.T
    mask = mask / mask.max()
    # amount 만큼만 어둡게 한다 — 1.0 이어도 가장자리가 완전히 검게 되지는 않는다.
    mask = 1.0 - amount * (1.0 - mask)

    return _clip_uint8(image.astype(np.float32) * mask[:, :, np.newaxis])


def auto_enhance(image: np.ndarray) -> np.ndarray:
    """자동 보정 — CLAHE 로 국소 대비를 올린다.

    전역 히스토그램 평활화(equalizeHist)를 쓰지 않는 이유: 하늘처럼 넓고 평탄한 영역이
    있으면 그쪽에 히스토그램이 쏠려 나머지가 과보정된다. CLAHE 는 타일 단위라 그 문제가 없다.

    L 채널에만 적용한다. RGB 각각에 걸면 색상이 틀어진다.
    """
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
    lightness, a_channel, b_channel = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    merged = cv2.merge((clahe.apply(lightness), a_channel, b_channel))
    return cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)


def apply_preset(image: np.ndarray, preset: FilterPreset) -> np.ndarray:
    """프리셋 적용.

    각 프리셋은 위의 원자 연산 조합이다. 별도 LUT 파일로 두지 않은 이유는, 조합이 코드로
    보이면 "왜 이 필터가 이렇게 보이는가" 를 읽어서 답할 수 있기 때문이다.
    """
    match preset:
        case FilterPreset.NONE:
            return image
        case FilterPreset.CLARITY:
            return auto_enhance(image)
        case FilterPreset.WARM:
            return adjust_saturation(adjust_warmth(image, 0.4), 0.1)
        case FilterPreset.COOL:
            return adjust_saturation(adjust_warmth(image, -0.4), 0.05)
        case FilterPreset.MONO:
            # 3채널을 유지한다. 1채널로 두면 이후 연산과 저장 경로가 채널 수로 갈린다.
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
        case FilterPreset.FADE:
            # 대비를 낮추고 살짝 밝게 — 필름 바랜 느낌.
            faded = adjust_brightness_contrast(image, brightness=0.08, contrast=-0.25)
            return adjust_saturation(faded, -0.2)
        case FilterPreset.VIVID:
            vivid = adjust_saturation(image, 0.45)
            return adjust_brightness_contrast(vivid, brightness=0.0, contrast=0.15)


def decode_image(data: bytes, max_bytes: int) -> np.ndarray:
    """바이트를 이미지로 디코드한다.

    크기 상한을 디코드 **전에** 적용한다. 디코드 후에 검사하면 압축 폭탄(작은 파일이 거대한
    비트맵으로 펼쳐지는 이미지)이 이미 메모리를 다 먹은 뒤다.
    """
    if len(data) > max_bytes:
        raise ValueError(f"원본이 상한({max_bytes}바이트)을 초과한다")

    buffer = np.frombuffer(data, dtype=np.uint8)
    image = cv2.imdecode(buffer, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("이미지를 디코드할 수 없다")

    height, width = image.shape[:2]
    if height * width > 50_000_000:
        raise ValueError(f"해상도가 과도하다 ({width}x{height})")
    return image


def encode_jpeg(image: np.ndarray, quality: int = 88) -> bytes:
    """JPEG 로 인코드한다."""
    ok, buffer = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("JPEG 인코드에 실패했다")
    return buffer.tobytes()
