"""모듈 계약 검증.

REAL 과 FAKE 가 같은 판정을 해야 CI(FAKE)가 통과했는데 운영(REAL)에서 실패하는 상황을
막을 수 있다. 그 동등성을 테스트로 고정한다.
"""

from __future__ import annotations

import numpy as np
import pytest

from modules.base_module import ModuleRequest, ModuleState
from modules.filters import encode_jpeg
from modules.imaging_module import FakeImagingModule, ImagingModule


@pytest.fixture
def source_bytes() -> bytes:
    image = np.full((48, 48, 3), 120, dtype=np.uint8)
    return encode_jpeg(image)


def make_request(source: bytes, preset: str = "WARM", **adjustments: float) -> ModuleRequest:
    return ModuleRequest(
        request_id="req-1", media_id="m-1", owner_id="o-1",
        payload={"source_bytes": source, "preset": preset, "adjustments": adjustments},
        trace_id="t-1",
    )


@pytest.mark.asyncio
async def test_초기화_전에는_처리를_거부한다(source_bytes: bytes) -> None:
    module = ImagingModule(max_source_bytes=1 << 20)
    assert module.state == ModuleState.STOPPED

    # 준비되지 않은 모듈에 요청이 들어오면 조용히 실패하지 않고 사유를 돌려줘야 한다.
    response = await module.run_guarded(make_request(source_bytes))
    assert not response.success
    assert "준비되지" in (response.error or "")


@pytest.mark.asyncio
async def test_REAL_모듈이_필터를_적용한다(source_bytes: bytes) -> None:
    module = ImagingModule(max_source_bytes=1 << 20)
    await module.initialize()
    assert module.state == ModuleState.READY

    response = await module.run_guarded(make_request(source_bytes, preset="WARM"))
    assert response.success, response.error
    assert response.data["image_bytes"] != source_bytes, "필터가 적용되지 않았다"
    assert response.elapsed_ms >= 0

    await module.shutdown()
    assert module.state == ModuleState.STOPPED


@pytest.mark.asyncio
async def test_처리_후_READY_로_돌아온다(source_bytes: bytes) -> None:
    # BUSY 로 남으면 다음 요청이 전부 거부된다.
    module = ImagingModule(max_source_bytes=1 << 20)
    await module.initialize()

    await module.run_guarded(make_request(source_bytes))
    assert module.state == ModuleState.READY

    second = await module.run_guarded(make_request(source_bytes))
    assert second.success


@pytest.mark.asyncio
async def test_한_건의_실패가_모듈을_고장내지_않는다(source_bytes: bytes) -> None:
    """실패 후에도 정상 요청이 처리되어야 한다.

    ERROR 로 전이시키면 잘못된 요청 하나가 이후 모든 요청을 막는다.
    """
    module = ImagingModule(max_source_bytes=1 << 20)
    await module.initialize()

    bad = await module.run_guarded(make_request(b"not an image", preset="NONE"))
    assert not bad.success
    assert module.state == ModuleState.READY

    good = await module.run_guarded(make_request(source_bytes))
    assert good.success


@pytest.mark.asyncio
@pytest.mark.parametrize("module_factory", [
    lambda: ImagingModule(max_source_bytes=1 << 20),
    lambda: FakeImagingModule(),
])
async def test_REAL_과_FAKE_가_같은_프리셋_판정을_한다(module_factory, source_bytes: bytes) -> None:
    """FAKE 가 더 관대하면 CI 는 통과하는데 운영에서 실패한다."""
    module = module_factory()
    await module.initialize()

    unknown = await module.run_guarded(make_request(source_bytes, preset="NOT_A_PRESET"))
    assert not unknown.success
    assert "프리셋" in (unknown.error or "")

    known = await module.run_guarded(make_request(source_bytes, preset="MONO"))
    assert known.success


@pytest.mark.asyncio
async def test_통계가_성공과_실패를_구분해_센다(source_bytes: bytes) -> None:
    module = ImagingModule(max_source_bytes=1 << 20)
    await module.initialize()

    await module.run_guarded(make_request(source_bytes))
    await module.run_guarded(make_request(b"broken", preset="NONE"))

    stats = module.stats()
    assert stats["processed"] == 1
    assert stats["failed"] == 1
    assert stats["lastError"] is not None
    # 평균은 성공 건만으로 낸다. 0 나눗셈이 나면 상태 파일 기록이 통째로 실패한다.
    assert stats["avgMs"] >= 0


@pytest.mark.asyncio
async def test_크기_상한이_모듈에서도_적용된다() -> None:
    tiny_limit = ImagingModule(max_source_bytes=10)
    await tiny_limit.initialize()

    big = encode_jpeg(np.full((64, 64, 3), 200, dtype=np.uint8))
    response = await tiny_limit.run_guarded(make_request(big, preset="NONE"))
    assert not response.success
    assert "상한" in (response.error or "")
