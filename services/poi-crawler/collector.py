"""수집 오케스트레이션.

  POST_CREATED 수신 → 위치 정규화 → 캐시 확인 → 크롤링 → 캐시 저장 → POI_RESOLVED 발행

**fail-open 이 전 단계 정책**이다. 검색 실패·파싱 실패·캐시 실패 모두 로깅만 하고 루프를
끊지 않는다. POI 는 부가 정보이고, 그것 때문에 게시물 흐름이 멈추면 안 된다.
"""

from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor

from config import Settings
from normalize import is_probably_location, normalize_location
from parser import ParsedPoi, parse_place, parse_search_results
from source.client import PoiSourceClient
from storage.redis_store import PoiCache

logger = logging.getLogger(__name__)


class Collector:
    def __init__(self, settings: Settings, client: PoiSourceClient, cache: PoiCache) -> None:
        self._settings = settings
        self._client = client
        self._cache = cache
        # 상세 페이지 fetch 를 병렬로 한다. 동시 수는 설정에서 오며 보수적으로 잡는다 —
        # 남의 서버를 때리는 작업이다.
        self._pool = ThreadPoolExecutor(
            max_workers=settings.fetch_concurrency, thread_name_prefix="poi-fetch",
        )

    def resolve(self, raw_location: str) -> ParsedPoi | None:
        """위치 문자열을 POI 로 해석한다. 실패하면 None.

        캐시 우선. 미스일 때만 크롤링하며, 해석 실패도 짧게 캐시해 같은 문자열을 주기마다
        다시 크롤링하지 않는다.
        """
        normalised = normalize_location(raw_location)

        # 명백히 장소가 아닌 입력을 먼저 거른다. 사용자는 위치 칸에 "오늘 최고 🎉" 같은
        # 것도 적고, 그것을 전부 크롤링하면 무의미한 외부 요청이 대부분을 차지한다.
        if not is_probably_location(normalised):
            return None

        cached = self._cache.get(normalised)
        if cached != "MISS":
            # None(부정 캐시) 또는 ParsedPoi. 둘 다 크롤링하지 않는다.
            return cached if isinstance(cached, ParsedPoi) else None

        poi = self._crawl(normalised)
        if poi is None or not poi.is_usable:
            self._cache.put_negative(normalised)
            return None

        self._cache.put(normalised, poi)
        return poi

    def _crawl(self, query: str) -> ParsedPoi | None:
        """검색 → 상세 페이지 순으로 훑는다."""
        search_html = self._client.search(query)
        if search_html is None:
            return None

        links = parse_search_results(search_html, limit=3)
        if not links:
            logger.info("검색 결과 없음", extra={"fields": {"query": query}})
            return None

        # 상위 후보를 병렬로 가져와 첫 번째 쓸만한 것을 쓴다. 순차로 하면 첫 후보가
        # 느릴 때 전체가 그만큼 늦어진다.
        futures = [self._pool.submit(self._client.detail, link) for link in links]

        for future in futures:
            try:
                html = future.result(timeout=self._settings.request_timeout_sec * 2)
            except Exception as exc:  # noqa: BLE001 - 한 후보의 실패가 나머지를 막으면 안 된다
                logger.debug("상세 조회 실패", extra={"fields": {"error": str(exc)}})
                continue

            if html is None:
                continue

            poi = parse_place(html)
            # 좌표가 있는 것을 우선한다. 이름만 있는 POI 는 지도에 찍을 수 없다.
            if poi.is_mappable:
                return poi

        # 좌표 있는 후보가 없으면 이름만이라도 있는 첫 결과를 쓴다.
        for future in futures:
            try:
                html = future.result(timeout=0)
            except Exception:  # noqa: BLE001
                continue
            if html is None:
                continue
            poi = parse_place(html)
            if poi.is_usable:
                logger.info("좌표 없는 POI", extra={"fields": {"query": query, "name": poi.name}})
                return poi

        return None

    def close(self) -> None:
        # 진행 중 fetch 를 기다린다. 즉시 종료하면 상대 서버에 끊긴 연결이 남는다.
        self._pool.shutdown(wait=True, cancel_futures=False)
        self._client.close()
