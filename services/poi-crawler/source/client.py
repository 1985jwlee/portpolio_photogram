"""POI 소스 HTTP 클라이언트.

남의 서버를 때리는 작업이다. 그 전제 위에서 설계한다:

  - **요청 간 최소 간격**을 둔다. 크롤링 예절이자 차단 방지책이다.
  - **동시 요청 수를 제한**한다. 병렬로 몰아치면 상대 서버에 부하가 되고, 그것이 곧
    차단으로 돌아온다.
  - **실패는 예외가 아니라 None** 이다. 남의 서버는 언제든 느려지거나 형식을 바꾸며,
    그때마다 파이프라인이 서면 안 된다.
"""

from __future__ import annotations

import logging
import threading
import time
from urllib.parse import urljoin

import requests

logger = logging.getLogger(__name__)

#: 이 크롤러를 식별하는 UA. 익명 UA 로 남의 서버를 때리면 차단 시 연락받을 방법이 없다.
_USER_AGENT = "PhotogramPOIBot/1.0 (+https://photogram.example/bot)"


class RateLimiter:
    """요청 간 최소 간격을 강제한다.

    스레드 로컬이 아니라 공유 상태다 — ThreadPoolExecutor 의 워커들이 각자 간격을 지키면
    전체 요청률이 워커 수만큼 곱해진다.
    """

    def __init__(self, min_interval_sec: float) -> None:
        self._min_interval = min_interval_sec
        self._lock = threading.Lock()
        self._last_at = 0.0

    def wait(self) -> None:
        with self._lock:
            elapsed = time.monotonic() - self._last_at
            remaining = self._min_interval - elapsed
            if remaining > 0:
                time.sleep(remaining)
            self._last_at = time.monotonic()


class PoiSourceClient:
    def __init__(self, base_url: str, timeout_sec: float, delay_sec: float) -> None:
        self._base_url = base_url
        self._timeout = timeout_sec
        self._limiter = RateLimiter(delay_sec)
        # 스레드 로컬 세션. requests.Session 은 스레드 안전하지 않은데, 커넥션 재사용은
        # 포기하고 싶지 않다.
        self._local = threading.local()

    def _session(self) -> requests.Session:
        session = getattr(self._local, "session", None)
        if session is None:
            session = requests.Session()
            session.headers.update({
                "User-Agent": _USER_AGENT,
                "Accept": "text/html,application/xhtml+xml",
                "Accept-Language": "ko,en;q=0.8",
            })
            self._local.session = session
        return session

    def _get(self, url: str) -> str | None:
        self._limiter.wait()
        try:
            response = self._session().get(url, timeout=self._timeout)
        except requests.RequestException as exc:
            logger.warning("요청 실패", extra={"fields": {"url": url, "error": str(exc)}})
            return None

        if response.status_code == 429:
            # 상대가 명시적으로 속도를 낮추라고 한 것이다. 재시도하지 않는다 —
            # 즉시 재시도는 차단을 앞당길 뿐이고, 이 POI 는 다음 주기에 다시 시도된다.
            logger.warning("레이트리밋 응답 — 이번 주기 포기", extra={"fields": {"url": url}})
            return None

        if response.status_code >= 400:
            logger.info(
                "비정상 응답", extra={"fields": {"url": url, "status": response.status_code}},
            )
            return None

        return response.text

    def search(self, query: str) -> str | None:
        """검색 결과 HTML. 실패하면 None."""
        url = urljoin(self._base_url, f"/search?q={requests.utils.quote(query)}")
        return self._get(url)

    def detail(self, path: str) -> str | None:
        """상세 페이지 HTML. 실패하면 None."""
        return self._get(urljoin(self._base_url, path))

    def close(self) -> None:
        session = getattr(self._local, "session", None)
        if session is not None:
            session.close()
