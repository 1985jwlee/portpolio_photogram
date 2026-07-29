"""저장소 — 오브젝트 스토리지 + 처리 이력.

이력을 남기는 이유: 같은 미디어에 대한 필터 요청이 재전달될 수 있고(Kafka 는
at-least-once), 이미 적용한 것을 다시 처리하면 CPU 를 태우고 같은 이벤트를 두 번 발행한다.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime

import asyncpg
from minio import Minio

from config import Settings

logger = logging.getLogger(__name__)


@dataclass(slots=True)
class StoredVariant:
    object_key: str
    width: int
    height: int
    size_bytes: int


class ObjectStore:
    """오브젝트 스토리지.

    minio 클라이언트는 동기 API 다. 블로킹 호출을 이벤트 루프에서 직접 하면 그동안
    Kafka 폴링이 멈추므로 전부 to_thread 로 넘긴다.
    """

    def __init__(self, settings: Settings) -> None:
        self._client = Minio(
            settings.s3_endpoint,
            access_key=settings.s3_access_key,
            secret_key=settings.s3_secret_key,
            secure=settings.s3_use_ssl,
        )
        self._bucket = settings.s3_bucket

    async def get(self, object_key: str) -> bytes:
        def _get() -> bytes:
            response = self._client.get_object(self._bucket, object_key)
            try:
                return response.read()
            finally:
                # 명시적으로 닫는다. 커넥션 풀로 돌아가지 않으면 결국 고갈된다.
                response.close()
                response.release_conn()

        return await asyncio.to_thread(_get)

    async def put(self, object_key: str, data: bytes, content_type: str = "image/jpeg") -> None:
        import io

        def _put() -> None:
            self._client.put_object(
                self._bucket, object_key, io.BytesIO(data), length=len(data),
                content_type=content_type,
            )

        await asyncio.to_thread(_put)


def filtered_object_key(owner_id: str, media_id: str, preset: str, ymd: str) -> str:
    """필터 적용 결과의 오브젝트 키.

    원본 파생본과 **다른 경로**에 저장한다. 덮어쓰면 필터를 되돌릴 수 없고, 사용자가
    "원본으로" 를 눌렀을 때 복구할 대상이 없다.

    날짜로 파티셔닝한다 — 평평한 키 공간은 수백만 오브젝트에서 수명주기 규칙과 프리픽스
    나열을 사실상 불가능하게 만든다.
    """
    return f"imaging/{ymd}/{owner_id}/{media_id}/{preset}.jpg"


class ImagingRepository:
    """처리 이력. `imaging` 스키마를 단독 소유한다."""

    def __init__(self, settings: Settings) -> None:
        self._dsn = settings.database_url
        self._pool: asyncpg.Pool | None = None

    async def connect(self) -> None:
        self._pool = await asyncpg.create_pool(
            self._dsn, min_size=2, max_size=10,
            # 유휴 커넥션이 서버의 idle timeout 보다 오래 살아남으면, 한동안 조용하다가
            # 들어온 첫 질의가 끊긴 커넥션을 잡는다.
            max_inactive_connection_lifetime=300.0,
        )
        await self._ensure_schema()

    async def _ensure_schema(self) -> None:
        """테이블을 만든다.

        Python 서비스에는 마이그레이션 도구를 두지 않았다. 테이블이 하나뿐이고 스키마가
        거의 변하지 않아서다 — 늘어나면 Alembic 을 도입해야 한다.
        """
        assert self._pool is not None
        async with self._pool.acquire() as conn:
            await conn.execute("""
                CREATE TABLE IF NOT EXISTS imaging.applied_filter (
                    media_id      uuid PRIMARY KEY,
                    owner_id      uuid NOT NULL,
                    preset        text NOT NULL,
                    object_key    text NOT NULL,
                    width         integer NOT NULL,
                    height        integer NOT NULL,
                    size_bytes    bigint NOT NULL,
                    elapsed_ms    integer NOT NULL,
                    created_at    timestamptz NOT NULL DEFAULT now()
                );
                CREATE INDEX IF NOT EXISTS applied_filter_owner_idx
                    ON imaging.applied_filter (owner_id, created_at DESC);
            """)

    async def already_applied(self, media_id: str, preset: str) -> bool:
        """같은 미디어에 같은 프리셋이 이미 적용됐는지.

        재전달로 같은 요청이 두 번 와도 CPU 를 다시 태우지 않는다. 프리셋이 다르면
        재처리가 맞다 — 사용자가 필터를 바꾼 것이다.
        """
        assert self._pool is not None
        row = await self._pool.fetchrow(
            "SELECT preset FROM imaging.applied_filter WHERE media_id = $1", media_id,
        )
        return row is not None and row["preset"] == preset

    async def record(
        self, media_id: str, owner_id: str, preset: str,
        variant: StoredVariant, elapsed_ms: int,
    ) -> None:
        """적용 이력 기록. 같은 미디어의 재적용은 덮어쓴다."""
        assert self._pool is not None
        await self._pool.execute(
            """
            INSERT INTO imaging.applied_filter
                (media_id, owner_id, preset, object_key, width, height, size_bytes, elapsed_ms, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (media_id) DO UPDATE SET
                preset = EXCLUDED.preset,
                object_key = EXCLUDED.object_key,
                width = EXCLUDED.width,
                height = EXCLUDED.height,
                size_bytes = EXCLUDED.size_bytes,
                elapsed_ms = EXCLUDED.elapsed_ms,
                created_at = EXCLUDED.created_at
            """,
            media_id, owner_id, preset, variant.object_key,
            variant.width, variant.height, variant.size_bytes,
            elapsed_ms, datetime.now(UTC),
        )

    async def ping(self) -> bool:
        if self._pool is None:
            return False
        try:
            await self._pool.fetchval("SELECT 1")
            return True
        except Exception:  # noqa: BLE001
            return False

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
