"""Redis 캐시.

api 가 지도 표시에 이 캐시를 읽는다. **키 형식이 api 와 일치해야 한다** — 다르면 여기서
쓰는 키와 api 가 읽는 키가 갈려 캐시가 영원히 비어 보인다. 에러 없이 느려지기만 하는
종류의 버그라 테스트로 고정했다.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict

import redis

from config import Settings
from normalize import cache_key
from parser import ParsedPoi

logger = logging.getLogger(__name__)


class PoiCache:
    def __init__(self, settings: Settings) -> None:
        self._client = redis.from_url(
            settings.redis_url,
            socket_timeout=3.0,
            socket_connect_timeout=3.0,
            decode_responses=True,
        )
        self._prefix = settings.redis_prefix
        self._ttl_sec = settings.cache_ttl_hours * 3600
        self._negative_ttl_sec = settings.negative_cache_ttl_minutes * 60

    def get(self, location: str) -> ParsedPoi | None | str:
        """캐시 조회.

        세 가지를 구분해 돌려준다:
          - ParsedPoi : 해석 성공
          - "MISS"    : 캐시에 없음 → 크롤링해야 한다
          - None      : 해석 실패가 캐시됨 → 다시 시도하지 않는다

        이 구분이 없으면 해석 불가능한 위치 문자열을 주기마다 다시 크롤링하게 된다.
        """
        key = cache_key(self._prefix, location)
        try:
            raw = self._client.get(key)
        except redis.RedisError as exc:
            # 캐시 장애는 "없음" 으로 다룬다. 크롤링이 조금 늘 뿐 동작은 이어진다.
            logger.warning("캐시 조회 실패", extra={"fields": {"error": str(exc)}})
            return "MISS"

        if raw is None:
            return "MISS"
        if raw == "":
            # 부정 캐시. 짧은 TTL 로 저장돼 있다.
            return None

        try:
            data = json.loads(raw)
            return ParsedPoi(**data)
        except (json.JSONDecodeError, TypeError) as exc:
            # 형식이 바뀐 옛 캐시. 삭제하고 미스로 처리한다 — 남겨두면 TTL 이 만료될
            # 때까지 계속 실패한다.
            logger.info("캐시 형식 불일치 — 삭제", extra={"fields": {"error": str(exc)}})
            self._client.delete(key)
            return "MISS"

    def put(self, location: str, poi: ParsedPoi) -> None:
        key = cache_key(self._prefix, location)
        try:
            self._client.setex(key, self._ttl_sec, json.dumps(asdict(poi), ensure_ascii=False))
        except redis.RedisError as exc:
            logger.warning("캐시 기록 실패", extra={"fields": {"error": str(exc)}})

    def put_negative(self, location: str) -> None:
        """해석 실패를 짧게 캐시한다.

        TTL 이 짧은 이유: 일시적 장애를 일주일간 기억하면 안 된다. 상대 서버가 복구되면
        곧 다시 시도해야 한다.
        """
        key = cache_key(self._prefix, location)
        try:
            self._client.setex(key, self._negative_ttl_sec, "")
        except redis.RedisError as exc:
            logger.warning("부정 캐시 기록 실패", extra={"fields": {"error": str(exc)}})

    def ping(self) -> bool:
        try:
            return bool(self._client.ping())
        except redis.RedisError:
            return False

    def close(self) -> None:
        try:
            self._client.close()
        except redis.RedisError:
            pass
