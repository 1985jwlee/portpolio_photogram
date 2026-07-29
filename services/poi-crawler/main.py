"""오케스트레이터.

POST_CREATED 를 구독해 게시물의 location 을 POI 로 해석하고 POI_RESOLVED 를 발행한다.

동기 코드다. imaging 과 달리 asyncio 를 쓰지 않는 이유: 이 서비스의 병렬성은 HTTP fetch
하나뿐이고 그건 ThreadPoolExecutor 로 충분하다. asyncio 를 얹으면 requests 를 aiohttp 로
바꿔야 하고, 얻는 것 없이 의존성만 는다.
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
import threading
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from confluent_kafka import Consumer, KafkaError, Producer
from google.protobuf.timestamp_pb2 import Timestamp

from collector import Collector
from config import Settings
from contracts import SCHEMA_VERSION, SUBSCRIPTIONS, TOPIC_POI_RESOLVED
from source.client import PoiSourceClient
from storage.redis_store import PoiCache

from photogram.v1 import common_pb2, events_pb2

logger = logging.getLogger("poi-crawler")

STATE_WRITE_INTERVAL_SEC = 30.0
STATE_MAX_AGE_SEC = 90.0


def configure_logging() -> None:
    class JsonFormatter(logging.Formatter):
        def format(self, record: logging.LogRecord) -> str:
            payload: dict[str, Any] = {
                "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S"),
                "level": record.levelname.lower(),
                "service": "poi-crawler",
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


def _uuid7() -> str:
    """UUIDv7. 컨슈머측 중복제거 테이블의 PK 로 쓰이므로 시간순 정렬이 필요하다."""
    millis = int(time.time() * 1000)
    raw = bytearray(os.urandom(16))
    raw[0:6] = millis.to_bytes(6, "big")
    raw[6] = (raw[6] & 0x0F) | 0x70
    raw[8] = (raw[8] & 0x3F) | 0x80
    return str(uuid.UUID(bytes=bytes(raw)))


class PoiCrawlerService:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._cache = PoiCache(settings)
        self._client = PoiSourceClient(
            settings.source_base_url, settings.request_timeout_sec, settings.request_delay_sec,
        )
        self._collector = Collector(settings, self._client, self._cache)

        self._consumer = Consumer({
            "bootstrap.servers": settings.kafka_brokers,
            "group.id": settings.consumer_group if settings.is_production
                        else f"{settings.consumer_group}-dev",
            "auto.offset.reset": "latest",
            "enable.auto.commit": False,
            "session.timeout.ms": 30_000,
            # 크롤링은 메시지당 수 초가 걸린다. 기본값이면 세션 타임아웃 안에 처리를
            # 못 끝내고 리밸런스가 반복된다.
            "max.poll.interval.ms": 300_000,
        })
        self._producer = Producer({
            "bootstrap.servers": settings.kafka_brokers,
            "acks": "all",
            "enable.idempotence": True,
            "linger.ms": 5,
        })

        self._stopping = threading.Event()
        self._started_at = datetime.now(UTC)
        self._metrics = {
            "received": 0, "resolved": 0, "skipped": 0, "failed": 0, "published": 0,
        }

    # ------------------------------------------------------------------ 실행

    def run(self) -> None:
        topics = [self._settings.topic(t) for t in SUBSCRIPTIONS]
        self._consumer.subscribe(topics)
        logger.info("컨슈머 구독", extra={"fields": {"topics": topics}})

        state_thread = threading.Thread(target=self._state_loop, name="state", daemon=True)
        state_thread.start()

        try:
            while not self._stopping.is_set():
                message = self._consumer.poll(0.5)
                if message is None:
                    continue
                if message.error():
                    if message.error().code() != KafkaError._PARTITION_EOF:
                        logger.error("Kafka 오류", extra={"fields": {"error": str(message.error())}})
                    continue

                self._metrics["received"] += 1
                self._handle(message.value())

                # 처리 성공 여부와 무관하게 커밋한다. 커밋하지 않으면 같은 메시지를
                # 영원히 재처리하고 파티션이 전진하지 않는다.
                self._consumer.commit(message, asynchronous=False)
        finally:
            # 명시적으로 닫아 파티션 할당을 반납한다.
            self._consumer.close()
            self._write_state("stopped")
            logger.info("종료")

    def _handle(self, raw: bytes) -> None:
        envelope = events_pb2.EventEnvelope()
        try:
            envelope.ParseFromString(raw)
        except Exception:  # noqa: BLE001
            logger.warning("봉투 디코드 실패 — 폐기")
            return

        if envelope.meta.version > SCHEMA_VERSION:
            logger.warning(
                "상위 버전 이벤트 — 처리하지 않음",
                extra={"fields": {"version": envelope.meta.version}},
            )
            return

        if envelope.WhichOneof("payload") != "post_created":
            return

        post = envelope.post_created
        # location 은 optional 이다. 대부분의 게시물에 없으므로 여기서 걸러내는 것이
        # 가장 큰 절감이다.
        if not post.HasField("location_label") or not post.location_label.strip():
            self._metrics["skipped"] += 1
            return

        label = post.location_label

        try:
            poi = self._collector.resolve(label)
        except Exception:  # noqa: BLE001 - 크롤링 실패가 컨슈머를 죽이면 안 된다
            self._metrics["failed"] += 1
            logger.exception("POI 해석 실패", extra={"fields": {"location": label}})
            return

        if poi is None:
            self._metrics["skipped"] += 1
            # 해석 실패도 발행한다. api 가 "해석 중" 상태를 영원히 붙들지 않게 하기 위해서다.
            self._publish(label, None, envelope.meta.trace_id)
            return

        self._metrics["resolved"] += 1
        self._publish(label, poi, envelope.meta.trace_id)

    def _publish(self, label: str, poi, trace_id: str) -> None:  # noqa: ANN001
        envelope = events_pb2.EventEnvelope()
        envelope.meta.event_id = _uuid7()
        envelope.meta.producer = "poi-crawler"
        envelope.meta.trace_id = trace_id
        envelope.meta.version = SCHEMA_VERSION

        now = Timestamp()
        now.FromDatetime(datetime.now(UTC))
        envelope.meta.occurred_at.CopyFrom(now)

        resolved = envelope.poi_resolved
        resolved.location_label = label
        resolved.resolved_at.CopyFrom(now)

        if poi is not None:
            target = resolved.poi
            target.poi_id = poi.name  # 소스가 안정적 id 를 주면 그것으로 교체한다
            target.name = poi.name
            target.address = poi.address
            target.category = poi.category
            target.source_url = self._settings.source_base_url
            # 좌표는 optional 이다. 없는데 0 으로 채우면 지도에 (0,0) 이 찍히고,
            # 그것은 정상 데이터처럼 보인다.
            if poi.latitude is not None and poi.longitude is not None:
                target.latitude = poi.latitude
                target.longitude = poi.longitude

        topic = self._settings.topic(TOPIC_POI_RESOLVED)
        try:
            self._producer.produce(
                topic=topic,
                key=label.encode("utf-8"),
                value=envelope.SerializeToString(),
                headers=[("event-id", envelope.meta.event_id.encode("utf-8"))],
            )
            self._producer.flush(10)
            self._metrics["published"] += 1
        except Exception as exc:  # noqa: BLE001
            logger.error("발행 실패", extra={"fields": {"topic": topic, "error": str(exc)}})

    # -------------------------------------------------------------- 상태 파일

    def _state_loop(self) -> None:
        while not self._stopping.wait(STATE_WRITE_INTERVAL_SEC):
            self._write_state("running")

    def _write_state(self, status: str) -> None:
        state = {
            "service": self._settings.service_name,
            "environment": self._settings.app_env,
            "status": status,
            "startedAt": self._started_at.isoformat(),
            "updatedAt": datetime.now(UTC).isoformat(),
            "geocoderEnabled": self._settings.geocoder_enabled,
            **self._metrics,
        }
        try:
            path = Path(self._settings.state_file_path)
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = path.with_suffix(path.suffix + ".tmp")
            temp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
            # 원자적 교체. 직접 덮어쓰면 헬스체크가 반쯤 쓰인 파일을 읽고 파싱에 실패해,
            # 정상인 서비스를 비정상으로 보고한다.
            temp.replace(path)
        except OSError as exc:
            logger.warning("상태 파일 기록 실패", extra={"fields": {"error": str(exc)}})

    def stop(self) -> None:
        self._stopping.set()
        self._collector.close()
        self._producer.flush(10)
        self._cache.close()


def check_state_file() -> int:
    """컨테이너 헬스체크. 존재가 아니라 신선도를 본다."""
    path = Path(os.environ.get("POI_STATE_FILE_PATH", "/msa-state/poi-crawler-state.json"))
    if not path.exists():
        return 1
    return 0 if (time.time() - path.stat().st_mtime) < STATE_MAX_AGE_SEC else 1


def main() -> int:
    configure_logging()
    settings = Settings()  # type: ignore[call-arg]  # 값은 환경변수에서 온다

    service = PoiCrawlerService(settings)

    def _shutdown(signum: int, _frame: Any) -> None:
        logger.info("종료 신호 수신", extra={"fields": {"signal": signum}})
        service.stop()

    # 시그널 배선을 실행 전에 해둔다 — 초기화 도중의 Ctrl-C 도 처리되어야 한다.
    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    service.run()
    return 0


if __name__ == "__main__":
    if "--healthcheck" in sys.argv:
        raise SystemExit(check_state_file())
    raise SystemExit(main())
