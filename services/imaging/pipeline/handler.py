"""필터 적용 파이프라인.

  MEDIA_PROCESSED 수신 → 중복 확인 → 원본 조회 → 필터 → 업로드 → 이력 기록 → 발행

media-service 의 파생본이 준비된 뒤에 동작한다. 원본에 바로 걸면 파생본마다 다시 필터를
적용해야 하므로 같은 작업을 네 번 하게 된다.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime

from config import Settings
from modules.base_module import BaseModule, ModuleRequest
from repositories.store import ImagingRepository, ObjectStore, StoredVariant, filtered_object_key
from scheduler.task_scheduler import Band, PriorityScheduler, Task

logger = logging.getLogger(__name__)

from photogram.v1 import common_pb2, events_pb2  # noqa: E402


#: protobuf enum → 필터 이름. 미지정은 NONE 으로 본다 — 구버전 프로듀서가 필드를 안
#: 채웠을 때 처리가 실패하는 것보다 원본 유지가 낫다.
_PRESET_NAMES = {
    common_pb2.FILTER_PRESET_UNSPECIFIED: "NONE",
    common_pb2.FILTER_PRESET_NONE: "NONE",
    common_pb2.FILTER_PRESET_CLARITY: "CLARITY",
    common_pb2.FILTER_PRESET_WARM: "WARM",
    common_pb2.FILTER_PRESET_COOL: "COOL",
    common_pb2.FILTER_PRESET_MONO: "MONO",
    common_pb2.FILTER_PRESET_FADE: "FADE",
    common_pb2.FILTER_PRESET_VIVID: "VIVID",
}

#: 필터를 적용할 파생본 규격. MEDIUM 하나만 만든다 — 필터 미리보기는 피드에서 보이고,
#: 전 규격을 만들면 저장 비용이 네 배가 되는데 대부분은 아무도 열지 않는다.
_TARGET_KIND = common_pb2.MEDIA_VARIANT_KIND_MEDIUM


class ImagingHandler:
    def __init__(
        self,
        settings: Settings,
        module: BaseModule,
        objects: ObjectStore,
        repo: ImagingRepository,
        scheduler: PriorityScheduler,
        metrics: dict[str, int],
    ) -> None:
        self._settings = settings
        self._module = module
        self._objects = objects
        self._repo = repo
        self._scheduler = scheduler
        self._metrics = metrics

    async def on_event(self, envelope: events_pb2.EventEnvelope) -> None:
        """MEDIA_PROCESSED 를 받아 큐에 넣는다.

        여기서 바로 처리하지 않는 이유: 컨슈머 루프가 이미지 연산에 묶이면 그동안 폴링이
        멈추고, 세션 타임아웃 안에 처리를 못 끝내면 리밸런스가 반복된다.
        """
        if envelope.WhichOneof("payload") != "media_processed":
            return

        payload = envelope.media_processed

        # 실패한 미디어에는 필터를 걸 수 없다. 원본 파생본이 없기 때문이다.
        if payload.status != events_pb2.MediaProcessed.MEDIA_STATUS_READY:
            logger.info(
                "미디어 처리 실패분 — 필터 생략",
                extra={"fields": {"mediaId": payload.media_id}},
            )
            self._metrics["skipped"] += 1
            return

        variant = self._pick_variant(payload)
        if variant is None:
            # 작은 원본은 MEDIUM 이 생성되지 않는다(업스케일 금지). 가장 큰 것으로 떨어뜨린다.
            logger.warning(
                "대상 규격 없음 — 필터 생략",
                extra={"fields": {"mediaId": payload.media_id}},
            )
            self._metrics["skipped"] += 1
            return

        request = ModuleRequest(
            request_id=envelope.meta.event_id,
            media_id=payload.media_id,
            owner_id=payload.owner_id,
            trace_id=envelope.meta.trace_id,
            payload={
                "object_key": variant.object_key,
                # 프리셋은 MediaUploaded 에 실려 오지만 MediaProcessed 에는 없다.
                # api 가 게시물에 보관하므로, 여기서는 기본값으로 두고 명시 요청 시
                # 재적용한다 — 계약을 넓히기보다 기본 경로를 단순하게 유지한다.
                "preset": "NONE",
                "adjustments": {},
            },
        )

        # 대화형 밴드. 방금 올린 게시물이고 사용자가 화면에서 기다린다.
        if not self._scheduler.try_put(Task(band=Band.INTERACTIVE, payload=request)):
            self._metrics["rejected"] += 1
            logger.warning("큐 포화 — 요청 거부", extra={"fields": {"mediaId": payload.media_id}})

    @staticmethod
    def _pick_variant(payload: events_pb2.MediaProcessed) -> common_pb2.MediaVariant | None:
        """필터를 걸 파생본을 고른다. 요청 규격이 없으면 가장 큰 것으로 떨어진다."""
        by_kind = {v.kind: v for v in payload.variants}
        if _TARGET_KIND in by_kind:
            return by_kind[_TARGET_KIND]

        for kind in (
            common_pb2.MEDIA_VARIANT_KIND_LARGE,
            common_pb2.MEDIA_VARIANT_KIND_SMALL,
            common_pb2.MEDIA_VARIANT_KIND_THUMB,
        ):
            if kind in by_kind:
                return by_kind[kind]
        return None

    async def process(self, request: ModuleRequest, bus) -> None:  # noqa: ANN001 - 순환 import 회피
        """큐에서 꺼낸 작업 1건을 처리한다."""
        preset = request.payload["preset"]

        # 같은 미디어에 같은 프리셋이 이미 적용됐으면 건너뛴다. Kafka 재전달로 같은 요청이
        # 두 번 오는 것이 정상이므로, 없으면 CPU 를 두 번 태우고 같은 이벤트를 두 번 낸다.
        if await self._repo.already_applied(request.media_id, preset):
            self._metrics["duplicates"] += 1
            logger.info("이미 적용됨 — 건너뜀", extra={"fields": {"mediaId": request.media_id}})
            return

        try:
            source = await self._objects.get(request.payload["object_key"])
        except Exception as exc:  # noqa: BLE001
            await self._fail(request, bus, f"원본 조회 실패: {exc}")
            return

        response = await self._module.run_guarded(
            ModuleRequest(
                request_id=request.request_id,
                media_id=request.media_id,
                owner_id=request.owner_id,
                trace_id=request.trace_id,
                payload={**request.payload, "source_bytes": source},
            ),
        )

        if not response.success:
            await self._fail(request, bus, response.error or "알 수 없는 실패")
            return

        ymd = datetime.now(UTC).strftime("%Y/%m/%d")
        object_key = filtered_object_key(request.owner_id, request.media_id, preset, ymd)

        try:
            await self._objects.put(object_key, response.data["image_bytes"])
        except Exception as exc:  # noqa: BLE001
            await self._fail(request, bus, f"업로드 실패: {exc}")
            return

        # 크기는 원본 파생본과 같다. 필터는 픽셀 값만 바꾸고 해상도를 건드리지 않는다.
        stored = StoredVariant(
            object_key=object_key, width=0, height=0,
            size_bytes=len(response.data["image_bytes"]),
        )

        try:
            await self._repo.record(
                request.media_id, request.owner_id, preset, stored, response.elapsed_ms,
            )
        except Exception as exc:  # noqa: BLE001
            # 오브젝트는 이미 올라가 있다. DB 반영 실패를 성공으로 발행하면 api 가 존재하지
            # 않는 레코드를 참조하게 되므로 실패로 처리한다.
            await self._fail(request, bus, f"이력 기록 실패: {exc}")
            return

        variant = common_pb2.MediaVariant(
            kind=_TARGET_KIND, object_key=object_key,
            width=stored.width, height=stored.height, bytes=stored.size_bytes,
        )
        await bus.publish_imaging_completed(
            media_id=request.media_id, owner_id=request.owner_id,
            preset=_preset_value(preset), variant=variant,
            elapsed_ms=response.elapsed_ms, trace_id=request.trace_id,
        )

        self._metrics["processed"] += 1
        logger.info(
            "필터 적용 완료",
            extra={"fields": {
                "mediaId": request.media_id, "preset": preset, "elapsedMs": response.elapsed_ms,
            }},
        )

    async def _fail(self, request: ModuleRequest, bus, reason: str) -> None:  # noqa: ANN001
        """실패를 이벤트로 알린다.

        침묵하면 api 가 필터 적용을 영원히 기다리고, 사용자는 느린 건지 깨진 건지 모른다.
        """
        self._metrics["failed"] += 1
        logger.error(
            "필터 적용 실패",
            extra={"fields": {"mediaId": request.media_id, "reason": reason}},
        )
        await bus.publish_imaging_completed(
            media_id=request.media_id, owner_id=request.owner_id,
            preset=common_pb2.FILTER_PRESET_UNSPECIFIED, variant=None,
            elapsed_ms=0, trace_id=request.trace_id,
            failure_reason=reason[:300],
        )


def _preset_value(name: str) -> int:
    """필터 이름 → protobuf enum."""
    for value, label in _PRESET_NAMES.items():
        if label == name:
            return value
    return common_pb2.FILTER_PRESET_UNSPECIFIED
