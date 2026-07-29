"""Kafka 컨슈머 / 프로듀서.

실패 정책: 처리 → 안 되면 기록 → 오프셋 커밋. 커밋을 미루면 같은 독약 메시지를 영원히
재처리하고 파티션이 전진하지 않아, 한 건을 살리려다 컨슈머 그룹 전체가 갇힌다.

confluent-kafka 는 동기 API 다. asyncio 이벤트 루프에서 직접 poll 하면 그동안 다른 태스크가
멈추므로, 블로킹 호출은 전부 `asyncio.to_thread` 로 넘긴다.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from confluent_kafka import Consumer, KafkaError, KafkaException, Producer
from google.protobuf.timestamp_pb2 import Timestamp

from config import Settings
from contracts import SCHEMA_VERSION, SUBSCRIPTIONS, TOPIC_IMAGING_COMPLETED

logger = logging.getLogger(__name__)

# 생성된 protobuf 모듈. `buf generate` 산출물이며 커밋하지 않는다 —
# 계약이 코드보다 먼저 존재해야 한다.
from photogram.v1 import events_pb2, common_pb2  # noqa: E402


EventHandler = Callable[[events_pb2.EventEnvelope], Awaitable[None]]


def new_envelope(trace_id: str) -> events_pb2.EventEnvelope:
    """메타를 채운 봉투를 만든다.

    event_id 는 UUIDv7 이다 — 컨슈머측 중복제거 테이블의 PK 로 쓰이므로 시간순 정렬이
    필요하다. v4 를 쓰면 그 인덱스가 파편화되어 테이블이 커질수록 조회가 나빠진다.
    """
    envelope = events_pb2.EventEnvelope()
    envelope.meta.event_id = str(_uuid7())
    envelope.meta.producer = "imaging-service"
    envelope.meta.trace_id = trace_id
    envelope.meta.version = SCHEMA_VERSION

    now = Timestamp()
    now.FromDatetime(datetime.now(UTC))
    envelope.meta.occurred_at.CopyFrom(now)
    return envelope


def _uuid7() -> uuid.UUID:
    """UUIDv7. Python 3.12 에는 표준 구현이 없다."""
    import os
    import time

    millis = int(time.time() * 1000)
    raw = bytearray(os.urandom(16))
    raw[0:6] = millis.to_bytes(6, "big")
    # 버전 7, variant RFC 4122. 이 비트가 없으면 형식상 UUID 가 아니고,
    # 버전을 검사하는 소비자가 거부한다.
    raw[6] = (raw[6] & 0x0F) | 0x70
    raw[8] = (raw[8] & 0x3F) | 0x80
    return uuid.UUID(bytes=bytes(raw))


class KafkaBus:
    """컨슈머 + 프로듀서 묶음."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._consumer = Consumer({
            "bootstrap.servers": settings.kafka_brokers,
            "group.id": settings.consumer_group,
            "auto.offset.reset": "earliest",
            "enable.auto.commit": False,
            "session.timeout.ms": 30_000,
            # 이미지 처리는 메시지당 비용이 크다. 큰 배치를 받으면 세션 타임아웃 안에
            # 처리를 못 끝내고 리밸런스가 반복된다.
            "max.poll.interval.ms": 300_000,
        })
        self._producer = Producer({
            "bootstrap.servers": settings.kafka_brokers,
            "acks": "all",
            # 브로커측 재시도 중복 제거. 없으면 네트워크 재시도가 그대로 중복 메시지가 된다.
            "enable.idempotence": True,
            "linger.ms": 5,
            # 계약값(contracts/topics.json .compression). kafkajs 가 플러그인 없이 푸는 코덱이
            # gzip 뿐이라, snappy 로 두면 api 컨슈머가 크래시한다.
            "compression.type": "gzip",
        })
        self._running = False

    # ------------------------------------------------------------- 컨슈머

    async def run(self, handler: EventHandler, stop: asyncio.Event) -> None:
        topics = [self._settings.topic(t) for t in SUBSCRIPTIONS]
        self._consumer.subscribe(topics)
        self._running = True
        logger.info(
            "컨슈머 구독", extra={"fields": {"topics": topics, "group": self._settings.consumer_group}},
        )

        try:
            while not stop.is_set():
                # 짧은 타임아웃으로 폴링한다 — 종료 신호를 브로커 폴링이 끝날 때까지
                # 기다리지 않기 위해서다.
                message = await asyncio.to_thread(
                    self._consumer.poll, self._settings.poll_timeout_ms / 1000,
                )
                if message is None:
                    continue

                if message.error():
                    if message.error().code() == KafkaError._PARTITION_EOF:
                        continue
                    logger.error("Kafka 오류", extra={"fields": {"error": str(message.error())}})
                    continue

                await self._dispatch(message, handler)

                # 처리 성공 여부와 무관하게 커밋한다. 실패한 메시지는 이미 기록됐고,
                # 커밋하지 않으면 파티션이 전진하지 않는다.
                await asyncio.to_thread(self._consumer.commit, message, asynchronous=False)
        finally:
            self._running = False
            # 명시적으로 닫아 파티션 할당을 반납한다. 없으면 세션 타임아웃까지 리밸런스가
            # 지연되어 재배포 시 처리가 그만큼 멈춘다.
            await asyncio.to_thread(self._consumer.close)
            logger.info("컨슈머 종료")

    async def _dispatch(self, message: Any, handler: EventHandler) -> None:
        envelope = events_pb2.EventEnvelope()
        try:
            envelope.ParseFromString(message.value())
        except Exception:  # noqa: BLE001 - 디코드 실패는 재시도해도 같다
            logger.warning("봉투 디코드 실패 — 폐기", extra={"fields": {"topic": message.topic()}})
            return

        if not envelope.meta.event_id:
            logger.warning("event_id 없는 봉투 — 폐기", extra={"fields": {"topic": message.topic()}})
            return

        # 상위 버전은 처리하지 않는다. protobuf 는 모르는 필드를 조용히 무시하므로,
        # 이 게이트가 없으면 신버전 메시지가 "일부 필드가 빈" 정상 메시지처럼 처리된다.
        if envelope.meta.version > SCHEMA_VERSION:
            logger.warning(
                "상위 버전 이벤트 — 처리하지 않음",
                extra={"fields": {"version": envelope.meta.version, "supported": SCHEMA_VERSION}},
            )
            return

        try:
            await handler(envelope)
        except Exception:  # noqa: BLE001 - 핸들러 예외가 컨슈머를 죽이면 안 된다
            logger.exception(
                "이벤트 처리 실패", extra={"fields": {"eventId": envelope.meta.event_id}},
            )

    # ----------------------------------------------------------- 프로듀서

    async def publish_imaging_completed(
        self,
        media_id: str,
        owner_id: str,
        preset: int,
        variant: common_pb2.MediaVariant | None,
        elapsed_ms: int,
        trace_id: str,
        failure_reason: str | None = None,
    ) -> None:
        """필터 적용 결과를 발행한다.

        실패도 발행한다. 침묵하면 api 가 필터 적용을 영원히 기다리고, 사용자는 느린 건지
        깨진 건지 알 수 없다.
        """
        envelope = new_envelope(trace_id)
        completed = envelope.imaging_completed
        completed.media_id = media_id
        completed.owner_id = owner_id
        completed.applied_preset = preset
        completed.elapsed_ms = elapsed_ms

        if variant is not None:
            completed.filtered_variant.CopyFrom(variant)
        if failure_reason is not None:
            completed.failure_reason = failure_reason

        topic = self._settings.topic(TOPIC_IMAGING_COMPLETED)
        payload = envelope.SerializeToString()

        def _produce() -> None:
            self._producer.produce(
                topic=topic,
                key=media_id.encode("utf-8"),
                value=payload,
                headers=[
                    # 헤더에 중복 기재한다. 컨슈머가 디코드 전에 필터링할 수 있고,
                    # DLQ 에 쌓인 메시지를 디코드 없이 분류할 수 있다.
                    ("event-id", envelope.meta.event_id.encode("utf-8")),
                    ("trace-id", trace_id.encode("utf-8")),
                ],
            )
            # 배달 보고를 기다린다. flush 없이 두면 프로세스가 죽을 때 전송 버퍼의
            # 메시지가 버려진다.
            self._producer.flush(10)

        try:
            await asyncio.to_thread(_produce)
        except (KafkaException, BufferError) as exc:
            logger.error(
                "발행 실패", extra={"fields": {"topic": topic, "mediaId": media_id, "error": str(exc)}},
            )

    def close(self) -> None:
        remaining = self._producer.flush(10)
        if remaining:
            logger.warning("미전송 메시지를 남기고 종료", extra={"fields": {"count": remaining}})
