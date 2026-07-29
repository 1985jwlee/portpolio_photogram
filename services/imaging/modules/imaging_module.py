"""필터 적용 모듈 — REAL / FAKE 두 구현.

같은 인터페이스라 DI 지점에서 교체된다. FAKE 는 OpenCV 를 import 하지 않으므로 라이브러리가
없는 환경에서도 파이프라인 전체(메시징·상태 전이·오류 처리)를 검증할 수 있다.
"""

from __future__ import annotations

import asyncio
import logging

from .base_module import BaseModule, ModuleRequest, ModuleResponse, ModuleState

logger = logging.getLogger(__name__)


class ImagingModule(BaseModule):
    """OpenCV 필터 적용 (REAL)."""

    def __init__(self, max_source_bytes: int) -> None:
        super().__init__()
        self._max_source_bytes = max_source_bytes

    @property
    def module_id(self) -> str:
        return "opencv-filter"

    @property
    def estimated_cost_ms(self) -> int:
        # 1080px 기준 실측 대략치. 스케줄러의 대기 시간 추정에만 쓰이므로 정확할 필요는 없다.
        return 120

    async def initialize(self) -> None:
        self._set_state(ModuleState.STARTING)
        # OpenCV import 를 여기서 한다. 모듈 로드 시점에 하면 FAKE 모드에서도 라이브러리가
        # 필요해져 "GPU/네이티브 의존 없이 돌린다" 는 목적이 무너진다.
        from . import filters  # noqa: PLC0415

        self._filters = filters
        self._set_state(ModuleState.READY)
        logger.info("이미징 모듈 준비 완료 module=%s", self.module_id)

    async def process(self, request: ModuleRequest) -> ModuleResponse:
        source: bytes = request.payload["source_bytes"]
        preset_name: str = request.payload.get("preset", "NONE")
        adjustments: dict[str, float] = request.payload.get("adjustments", {})

        try:
            preset = self._filters.FilterPreset(preset_name)
        except ValueError:
            # 모르는 프리셋은 실패로 처리한다. NONE 으로 떨어뜨리면 사용자가 고른 필터가
            # 조용히 무시되고, 결과물만 보고는 원인을 알 수 없다.
            return ModuleResponse(
                request_id=request.request_id, success=False,
                error=f"알 수 없는 프리셋: {preset_name}",
            )

        # 이미지 연산은 CPU 를 붙잡는다. 이벤트 루프에서 직접 돌리면 그동안 Kafka 폴링과
        # 다른 모든 태스크가 멈춘다.
        result = await asyncio.to_thread(
            self._apply, source, preset, adjustments,
        )

        return ModuleResponse(
            request_id=request.request_id, success=True,
            data={"image_bytes": result, "preset": str(preset)},
        )

    def _apply(self, source: bytes, preset, adjustments: dict[str, float]) -> bytes:
        f = self._filters
        image = f.decode_image(source, self._max_source_bytes)

        image = f.apply_preset(image, preset)

        # 수동 보정은 프리셋 뒤에 적용한다. 순서를 바꾸면 프리셋이 사용자의 조정을 덮어써서
        # 슬라이더를 움직여도 결과가 안 바뀌는 것처럼 보인다.
        if adjustments.get("auto_enhance"):
            image = f.auto_enhance(image)
        if "brightness" in adjustments or "contrast" in adjustments:
            image = f.adjust_brightness_contrast(
                image,
                adjustments.get("brightness", 0.0),
                adjustments.get("contrast", 0.0),
            )
        if "saturation" in adjustments:
            image = f.adjust_saturation(image, adjustments["saturation"])
        if "warmth" in adjustments:
            image = f.adjust_warmth(image, adjustments["warmth"])
        if "vignette" in adjustments:
            image = f.apply_vignette(image, adjustments["vignette"])

        return f.encode_jpeg(image)

    async def shutdown(self) -> None:
        self._set_state(ModuleState.STOPPED)


class FakeImagingModule(BaseModule):
    """OpenCV 없이 도는 대역 (FAKE).

    원본 바이트를 그대로 돌려준다. 이미지가 실제로 변형되지 않는다는 점은 명확히 해둬야
    한다 — 이 모듈로 필터 품질을 검증할 수는 없고, 검증 대상은 그 바깥의 파이프라인이다.
    """

    KNOWN_PRESETS = frozenset({"NONE", "CLARITY", "WARM", "COOL", "MONO", "FADE", "VIVID"})

    @property
    def module_id(self) -> str:
        return "fake-filter"

    @property
    def estimated_cost_ms(self) -> int:
        return 1

    async def initialize(self) -> None:
        self._set_state(ModuleState.READY)
        logger.warning("FAKE 모드로 기동 — 이미지가 실제로 변형되지 않는다")

    async def process(self, request: ModuleRequest) -> ModuleResponse:
        preset = request.payload.get("preset", "NONE")
        # REAL 과 같은 판정을 한다. FAKE 가 더 관대하면 CI 는 통과하는데 운영에서 실패한다.
        if preset not in self.KNOWN_PRESETS:
            return ModuleResponse(
                request_id=request.request_id, success=False,
                error=f"알 수 없는 프리셋: {preset}",
            )

        return ModuleResponse(
            request_id=request.request_id, success=True,
            data={"image_bytes": request.payload["source_bytes"], "preset": preset},
        )

    async def shutdown(self) -> None:
        self._set_state(ModuleState.STOPPED)
