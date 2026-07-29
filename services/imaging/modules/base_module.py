"""처리 모듈 기반 계약.

모든 처리 모듈은 이 ABC 를 상속한다. 목적은 두 가지다.

1. **수명주기 고정** — 초기화·처리·종료가 어디서 일어나는지 모듈마다 다르면, 무거운 자원을
   생성자에서 잡는 모듈이 생기고 그때부터 기동 순서가 암묵적 계약이 된다.
2. **교체 가능성** — REAL/FAKE 를 같은 인터페이스로 두면 인프라 없는 CI 에서 파이프라인
   전체를 돌릴 수 있다.

상태 전이는 STOPPED → STARTING → READY ↔ BUSY → ERROR 다. BUSY 를 별도로 두는 이유는
"준비됐지만 지금 바쁘다" 와 "고장났다" 를 구분해야 스케줄러가 대기할지 우회할지 판단할 수
있기 때문이다.
"""

from __future__ import annotations

import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any


class ModuleState(StrEnum):
    STOPPED = "STOPPED"
    STARTING = "STARTING"
    READY = "READY"
    BUSY = "BUSY"
    ERROR = "ERROR"


@dataclass(slots=True)
class ModuleRequest:
    """처리 요청."""

    request_id: str
    media_id: str
    owner_id: str
    payload: dict[str, Any] = field(default_factory=dict)
    trace_id: str = ""


@dataclass(slots=True)
class ModuleResponse:
    """처리 결과.

    실패를 예외가 아니라 값으로 돌려준다. 예외로 던지면 호출부가 "처리 실패" 와
    "인프라 장애" 를 구분하지 못하고, 전자는 결과를 발행해야 하는데 후자는 재시도해야 한다.
    """

    request_id: str
    success: bool
    data: dict[str, Any] = field(default_factory=dict)
    error: str | None = None
    elapsed_ms: int = 0


class BaseModule(ABC):
    """처리 모듈 계약."""

    def __init__(self) -> None:
        self._state = ModuleState.STOPPED
        self._processed = 0
        self._failed = 0
        self._total_ms = 0
        self._last_error: str | None = None

    # ------------------------------------------------------------------ 계약

    @property
    @abstractmethod
    def module_id(self) -> str:
        """모듈 식별자. 로그·메트릭 라벨로 쓰인다."""

    @property
    @abstractmethod
    def estimated_cost_ms(self) -> int:
        """1건 처리의 대략적 비용(ms).

        스케줄러가 큐 대기 시간을 추정하는 데 쓴다. 정확할 필요는 없고, 모듈 간 상대적
        크기만 맞으면 된다.
        """

    @abstractmethod
    async def initialize(self) -> None:
        """무거운 자원을 여기서 잡는다. 생성자에서 잡으면 기동 순서가 암묵적 계약이 된다."""

    @abstractmethod
    async def process(self, request: ModuleRequest) -> ModuleResponse:
        """1건 처리. 실패는 예외가 아니라 ModuleResponse.success=False 로 돌려준다."""

    @abstractmethod
    async def shutdown(self) -> None:
        """자원 해제. 종료 경로에서 반드시 호출된다."""

    # ------------------------------------------------------------------ 공통

    @property
    def state(self) -> ModuleState:
        return self._state

    def _set_state(self, state: ModuleState) -> None:
        self._state = state

    def _record_success(self, elapsed_ms: int) -> None:
        self._processed += 1
        self._total_ms += elapsed_ms

    def _record_failure(self, message: str) -> None:
        self._failed += 1
        self._last_error = message

    def stats(self) -> dict[str, Any]:
        return {
            "moduleId": self.module_id,
            "state": str(self._state),
            "processed": self._processed,
            "failed": self._failed,
            # 평균은 0 나눗셈을 피해 처리 건이 있을 때만 낸다.
            "avgMs": round(self._total_ms / self._processed) if self._processed else 0,
            "lastError": self._last_error,
        }

    async def run_guarded(self, request: ModuleRequest) -> ModuleResponse:
        """상태 전이와 통계를 감싸 처리한다.

        구현체가 매번 BUSY 전이와 통계 기록을 반복하지 않도록 여기서 처리한다 — 반복시키면
        언젠가 한 모듈이 빠뜨리고, 그 모듈만 메트릭에서 사라진다.
        """
        if self._state not in (ModuleState.READY, ModuleState.BUSY):
            return ModuleResponse(
                request_id=request.request_id,
                success=False,
                error=f"모듈이 준비되지 않았다 (state={self._state})",
            )

        started = time.perf_counter()
        self._set_state(ModuleState.BUSY)
        try:
            response = await self.process(request)
        except Exception as exc:  # noqa: BLE001 - 모듈 예외가 워커를 죽이면 안 된다
            elapsed = int((time.perf_counter() - started) * 1000)
            self._record_failure(str(exc))
            # ERROR 로 두지 않는다. 한 건의 실패는 모듈 고장이 아니며, ERROR 로 만들면
            # 이후 정상 요청까지 거부된다.
            self._set_state(ModuleState.READY)
            return ModuleResponse(
                request_id=request.request_id, success=False,
                error=f"{type(exc).__name__}: {exc}", elapsed_ms=elapsed,
            )

        elapsed = int((time.perf_counter() - started) * 1000)
        response.elapsed_ms = elapsed
        if response.success:
            self._record_success(elapsed)
        else:
            self._record_failure(response.error or "unknown")
        self._set_state(ModuleState.READY)
        return response
