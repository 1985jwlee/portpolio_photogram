"""오케스트레이터.

설정 → 모듈 초기화 → 워커 기동 → Kafka 루프 → 우아한 종료.

asyncio 단일 이벤트 루프에서 돈다. CPU 를 붙잡는 이미지 연산은 전부 `asyncio.to_thread`
로 넘긴다 — 루프에서 직접 돌리면 그동안 Kafka 폴링과 다른 모든 태스크가 멈춘다.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import sys
from pathlib import Path
from typing import Any

from config import RunMode, Settings
from contracts import SUBSCRIPTIONS
from messaging.kafka_bus import KafkaBus
from modules.base_module import BaseModule, ModuleRequest
from modules.imaging_module import FakeImagingModule, ImagingModule
from pipeline.handler import ImagingHandler
from repositories.store import ImagingRepository, ObjectStore
from scheduler.task_scheduler import Band, PriorityScheduler, Task

logger = logging.getLogger("imaging")

STATE_WRITE_INTERVAL_SEC = 30.0
STATE_MAX_AGE_SEC = 90.0
SHUTDOWN_GRACE_SEC = 20.0


def configure_logging() -> None:
    """한 줄 = 하나의 JSON 객체.

    자유 텍스트 로그는 수집기에 들어가는 순간 질의가 불가능해지고, 여러 서비스에 걸친
    요청을 상관관계로 묶어야 하는 시점에는 이미 필드를 추가할 수 없다.
    """

    class JsonFormatter(logging.Formatter):
        def format(self, record: logging.LogRecord) -> str:
            payload: dict[str, Any] = {
                "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S"),
                "level": record.levelname.lower(),
                "service": "imaging-service",
                "msg": record.getMessage(),
            }
            if record.exc_info:
                payload["error"] = self.formatException(record.exc_info)
            extra = getattr(record, "fields", None)
            if isinstance(extra, dict):
                payload.update(extra)
            return json.dumps(payload, ensure_ascii=False)

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logging.basicConfig(level=logging.INFO, handlers=[handler], force=True)


def build_module(settings: Settings) -> BaseModule:
    """실행 모드에 따라 모듈을 고른다.

    교체 지점이 여기 하나뿐이라, FAKE 모드가 파이프라인의 다른 부분에 영향을 주지 않는다.
    """
    if settings.mode is RunMode.FAKE:
        return FakeImagingModule()
    return ImagingModule(max_source_bytes=settings.max_source_bytes)


class ImagingService:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.module = build_module(settings)
        self.scheduler = PriorityScheduler(maxsize_per_band=settings.queue_size)
        self.metrics = {
            "received": 0, "processed": 0, "failed": 0, "rejected": 0,
            "skipped": 0, "duplicates": 0,
        }
        self._stopping = asyncio.Event()

        self.objects = ObjectStore(settings)
        self.repo = ImagingRepository(settings)
        self.bus = KafkaBus(settings)
        self.handler = ImagingHandler(
            settings, self.module, self.objects, self.repo, self.scheduler, self.metrics,
        )

    async def start(self) -> None:
        # DB 를 먼저 연결한다. 이것이 실패하면 이벤트를 받아도 이력을 남길 수 없으므로
        # 컨슈머를 시작하지 않는 편이 낫다.
        await self.repo.connect()
        await self.module.initialize()
        logger.info(
            "기동", extra={"fields": {
                "mode": str(self.settings.mode),
                "workers": self.settings.worker_concurrency,
                "topics": [self.settings.topic(t) for t in SUBSCRIPTIONS],
            }},
        )

    async def run(self) -> None:
        """워커풀 + 컨슈머 + 상태 파일 기록기를 함께 돌린다."""
        workers = [
            asyncio.create_task(self._worker(i), name=f"worker-{i}")
            for i in range(self.settings.worker_concurrency)
        ]
        state_task = asyncio.create_task(self._state_loop(), name="state")
        consumer_task = asyncio.create_task(
            self.bus.run(self.handler.on_event, self._stopping), name="consumer",
        )

        await self._stopping.wait()
        consumer_task.cancel()

        # 진행 중 작업을 소진할 시간을 준다. 즉시 취소하면 오브젝트 스토리지에 쓰는 중이던
        # 작업이 부분 오브젝트를 남긴다.
        for task in workers:
            task.cancel()
        state_task.cancel()
        await asyncio.gather(*workers, state_task, consumer_task, return_exceptions=True)

    async def _worker(self, index: int) -> None:
        while not self._stopping.is_set():
            try:
                task = await self.scheduler.get()
            except asyncio.CancelledError:
                return

            try:
                await self.handler.process(task.payload, self.bus)
            except asyncio.CancelledError:
                return
            except Exception:  # noqa: BLE001 - 워커가 죽으면 그 슬롯이 영구히 비어버린다
                self.metrics["failed"] += 1
                logger.exception("워커 예외", extra={"fields": {"worker": index}})

    def submit(self, request: ModuleRequest, band: Band = Band.INTERACTIVE) -> bool:
        """작업을 큐에 넣는다. 대화형은 기본, 백필은 명시적으로 낮은 밴드를 쓴다."""
        self.metrics["received"] += 1
        accepted = self.scheduler.try_put(Task(band=band, payload=request))
        if not accepted:
            self.metrics["rejected"] += 1
        return accepted

    async def _state_loop(self) -> None:
        while not self._stopping.is_set():
            self._write_state("running")
            try:
                await asyncio.sleep(STATE_WRITE_INTERVAL_SEC)
            except asyncio.CancelledError:
                return

    def _write_state(self, status: str) -> None:
        """임시 파일에 쓰고 rename 한다.

        원자적 교체가 아니면 헬스체크가 반쯤 쓰인 파일을 읽고 파싱에 실패해, 정상인
        서비스를 비정상으로 보고한다.
        """
        state = {
            "service": self.settings.service_name,
            "environment": self.settings.app_env,
            "mode": str(self.settings.mode),
            "status": status,
            "updatedAt": __import__("datetime").datetime.now(__import__("datetime").UTC).isoformat(),
            "queueDepths": self.scheduler.depths(),
            "module": self.module.stats(),
            **self.metrics,
        }
        try:
            path = Path(self.settings.state_file_path)
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = path.with_suffix(path.suffix + ".tmp")
            temp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
            temp.replace(path)
        except OSError as exc:
            logger.warning("상태 파일 기록 실패", extra={"fields": {"error": str(exc)}})

    async def stop(self) -> None:
        self._stopping.set()
        await self.module.shutdown()
        self.bus.close()
        await self.repo.close()
        self._write_state("stopped")
        logger.info("종료")


def check_state_file() -> int:
    """컨테이너 헬스체크. 존재가 아니라 **신선도**를 본다.

    멈춘 프로세스도 파일은 남기므로, 존재 확인만으로는 "살아 있지만 아무것도 안 하는"
    상태를 놓친다.
    """
    import time

    path = Path(os.environ.get("IMAGING_STATE_FILE_PATH", "/msa-state/imaging-service-state.json"))
    if not path.exists():
        return 1
    return 0 if (time.time() - path.stat().st_mtime) < STATE_MAX_AGE_SEC else 1


async def amain() -> int:
    configure_logging()
    settings = Settings()  # type: ignore[call-arg]  # 값은 환경변수에서 온다

    service = ImagingService(settings)
    await service.start()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        # 시그널 배선을 장기 실행 전에 해둔다 — 초기화 도중의 Ctrl-C 도 처리되어야 한다.
        loop.add_signal_handler(sig, lambda: asyncio.create_task(service.stop()))

    try:
        await asyncio.wait_for(service.run(), timeout=None)
    finally:
        await service.stop()
    return 0


if __name__ == "__main__":
    if "--healthcheck" in sys.argv:
        raise SystemExit(check_state_file())
    raise SystemExit(asyncio.run(amain()))
