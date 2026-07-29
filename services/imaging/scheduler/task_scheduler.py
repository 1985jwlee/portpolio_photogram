"""우선순위 작업 스케줄러.

4개 밴드로 나눈다. 단일 FIFO 큐를 쓰면 배치 백필 수천 건이 들어온 순간 방금 게시한
사용자의 사진이 그 뒤에 줄을 서고, 체감 지연이 초 단위에서 분 단위가 된다.

밴드 순서:
  1. INTERACTIVE — 방금 올린 게시물. 사용자가 화면에서 기다리고 있다.
  2. RETRY       — 실패 재처리. 이미 한 번 기다린 사용자다.
  3. BATCH       — 일괄 재처리(프리셋 변경 등).
  4. BACKFILL    — 과거 데이터 소급 처리. 아무도 기다리지 않는다.

기아 방지: 상위 밴드만 계속 처리하면 하위 밴드가 영원히 밀린다. 상위 밴드를 연속으로 N번
처리하면 한 번은 하위를 강제로 꺼낸다.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from enum import IntEnum
from typing import Any


class Band(IntEnum):
    """낮을수록 높은 우선순위."""

    INTERACTIVE = 0
    RETRY = 1
    BATCH = 2
    BACKFILL = 3


@dataclass(slots=True)
class Task:
    band: Band
    payload: Any


class PriorityScheduler:
    """밴드별 큐 + 기아 방지."""

    #: 상위 밴드를 이만큼 연속 처리하면 하위를 한 번 강제로 꺼낸다.
    STARVATION_THRESHOLD = 16

    def __init__(self, maxsize_per_band: int) -> None:
        # 밴드마다 상한을 둔다. 전체 하나로 두면 백필이 큐를 다 채워 대화형 작업이
        # 들어갈 자리가 없어진다 — 우선순위를 나눈 의미가 사라진다.
        self._queues: dict[Band, asyncio.Queue[Task]] = {
            band: asyncio.Queue(maxsize=maxsize_per_band) for band in Band
        }
        self._consecutive_high = 0
        self._not_empty = asyncio.Event()

    async def put(self, task: Task) -> None:
        """작업을 넣는다. 해당 밴드가 가득 차면 대기한다(백프레셔)."""
        await self._queues[task.band].put(task)
        self._not_empty.set()

    def try_put(self, task: Task) -> bool:
        """비블로킹 삽입. 백필처럼 밀려도 되는 작업에 쓴다."""
        try:
            self._queues[task.band].put_nowait(task)
            self._not_empty.set()
            return True
        except asyncio.QueueFull:
            return False

    async def get(self) -> Task:
        """다음 작업을 꺼낸다. 비어 있으면 대기한다."""
        while True:
            task = self._pick()
            if task is not None:
                return task

            self._not_empty.clear()
            # 모든 큐가 빌 수 있으므로 이벤트로 기다린다. 폴링 루프는 유휴 시 CPU 를 태운다.
            await self._not_empty.wait()

    def _pick(self) -> Task | None:
        """기아 방지를 적용해 큐를 고른다."""
        starving = self._consecutive_high >= self.STARVATION_THRESHOLD

        if starving:
            # 하위 밴드부터 훑는다. 한 건이라도 있으면 그것을 처리하고 카운터를 리셋한다.
            for band in reversed(list(Band)):
                queue = self._queues[band]
                if not queue.empty():
                    self._consecutive_high = 0
                    return queue.get_nowait()
            # 하위가 전부 비었으면 기아가 아니다. 카운터만 리셋하고 정상 경로로 간다.
            self._consecutive_high = 0

        for band in Band:
            queue = self._queues[band]
            if not queue.empty():
                if band <= Band.RETRY:
                    self._consecutive_high += 1
                else:
                    self._consecutive_high = 0
                return queue.get_nowait()

        return None

    def depths(self) -> dict[str, int]:
        """밴드별 큐 길이. 어느 밴드가 밀리는지 관측하는 데 쓴다."""
        return {band.name: self._queues[band].qsize() for band in Band}

    def total_depth(self) -> int:
        return sum(q.qsize() for q in self._queues.values())
