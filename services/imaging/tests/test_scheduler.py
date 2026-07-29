"""우선순위 스케줄러 검증.

기아 방지는 눈으로 검토하기 어렵다 — 상위 밴드가 계속 들어오는 상황을 손으로 재현하기
번거롭기 때문이다. 그래서 테스트로 고정한다.
"""

from __future__ import annotations

import asyncio

import pytest

from scheduler.task_scheduler import Band, PriorityScheduler, Task


@pytest.mark.asyncio
async def test_높은_밴드가_먼저_나온다() -> None:
    scheduler = PriorityScheduler(maxsize_per_band=10)

    await scheduler.put(Task(Band.BACKFILL, "backfill"))
    await scheduler.put(Task(Band.BATCH, "batch"))
    await scheduler.put(Task(Band.INTERACTIVE, "interactive"))
    await scheduler.put(Task(Band.RETRY, "retry"))

    order = [(await scheduler.get()).payload for _ in range(4)]
    assert order == ["interactive", "retry", "batch", "backfill"]


@pytest.mark.asyncio
async def test_상위_밴드가_하위를_영원히_굶기지_않는다() -> None:
    """가장 중요한 성질.

    단일 FIFO 였다면 백필이 대화형 작업 뒤에 줄을 서지만, 순수 우선순위 큐는 반대 문제를
    낳는다 — 대화형이 끊이지 않으면 백필이 영원히 처리되지 않는다.
    """
    scheduler = PriorityScheduler(maxsize_per_band=1000)

    # 하위 밴드에 한 건을 넣어두고
    await scheduler.put(Task(Band.BACKFILL, "starving"))
    # 상위 밴드를 임계 이상 밀어 넣는다
    for i in range(scheduler.STARVATION_THRESHOLD + 5):
        await scheduler.put(Task(Band.INTERACTIVE, f"hot-{i}"))

    seen = [(await scheduler.get()).payload for _ in range(scheduler.STARVATION_THRESHOLD + 2)]
    assert "starving" in seen, "하위 밴드가 임계를 넘겨도 처리되지 않았다"


@pytest.mark.asyncio
async def test_하위가_비어_있으면_기아_처리로_지연되지_않는다() -> None:
    scheduler = PriorityScheduler(maxsize_per_band=1000)
    for i in range(scheduler.STARVATION_THRESHOLD + 3):
        await scheduler.put(Task(Band.INTERACTIVE, f"hot-{i}"))

    # 하위 밴드가 비어 있으면 강제 전환이 일어나도 정상 경로로 돌아와야 한다.
    seen = [(await scheduler.get()).payload for _ in range(scheduler.STARVATION_THRESHOLD + 3)]
    assert len(seen) == scheduler.STARVATION_THRESHOLD + 3
    assert all(p.startswith("hot-") for p in seen)


@pytest.mark.asyncio
async def test_밴드마다_독립적인_상한을_갖는다() -> None:
    """백필이 큐를 다 채워도 대화형 자리가 남아야 한다.

    전체 하나의 상한으로 두면 우선순위를 나눈 의미가 사라진다.
    """
    scheduler = PriorityScheduler(maxsize_per_band=2)

    assert scheduler.try_put(Task(Band.BACKFILL, "b1"))
    assert scheduler.try_put(Task(Band.BACKFILL, "b2"))
    assert not scheduler.try_put(Task(Band.BACKFILL, "b3")), "백필 밴드 상한이 적용되지 않았다"

    # 백필이 가득 차도 대화형은 들어간다.
    assert scheduler.try_put(Task(Band.INTERACTIVE, "i1"))


@pytest.mark.asyncio
async def test_비어_있으면_대기하다_도착하면_깨어난다() -> None:
    scheduler = PriorityScheduler(maxsize_per_band=10)

    async def produce_later() -> None:
        await asyncio.sleep(0.02)
        await scheduler.put(Task(Band.INTERACTIVE, "late"))

    producer = asyncio.create_task(produce_later())
    # 폴링 루프였다면 유휴 시 CPU 를 태운다. 이벤트 대기라 그렇지 않다.
    task = await asyncio.wait_for(scheduler.get(), timeout=1.0)
    await producer

    assert task.payload == "late"


@pytest.mark.asyncio
async def test_깊이_관측이_밴드별로_나온다() -> None:
    # 어느 밴드가 밀리는지 봐야 임계값이 적절한지 판단할 수 있다.
    scheduler = PriorityScheduler(maxsize_per_band=10)
    await scheduler.put(Task(Band.INTERACTIVE, "a"))
    await scheduler.put(Task(Band.BACKFILL, "b"))
    await scheduler.put(Task(Band.BACKFILL, "c"))

    depths = scheduler.depths()
    assert depths["INTERACTIVE"] == 1
    assert depths["BACKFILL"] == 2
    assert scheduler.total_depth() == 3
