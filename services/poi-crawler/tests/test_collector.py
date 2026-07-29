"""수집 오케스트레이션 검증.

캐시 3분기(미스 / 성공 캐시 / 부정 캐시)가 핵심이다. 이 구분이 없으면 해석 불가능한 위치
문자열을 주기마다 다시 크롤링하게 되고, 그 요청이 대부분을 차지한다.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import pytest

from collector import Collector
from parser import ParsedPoi


@dataclass
class FakeCache:
    """캐시 스텁. 조회 횟수를 세어 크롤링 회피를 검증한다."""

    store: dict[str, ParsedPoi | None] = field(default_factory=dict)
    negatives: set[str] = field(default_factory=set)
    puts: list[str] = field(default_factory=list)
    negative_puts: list[str] = field(default_factory=list)

    def get(self, location: str):  # noqa: ANN201
        if location in self.negatives:
            return None
        return self.store.get(location, "MISS")

    def put(self, location: str, poi: ParsedPoi) -> None:
        self.store[location] = poi
        self.puts.append(location)

    def put_negative(self, location: str) -> None:
        self.negatives.add(location)
        self.negative_puts.append(location)


@dataclass
class FakeClient:
    """소스 클라이언트 스텁. 요청 횟수를 세어 불필요한 외부 호출을 검증한다."""

    search_html: str | None = None
    detail_html: str | None = None
    search_calls: list[str] = field(default_factory=list)
    detail_calls: list[str] = field(default_factory=list)

    def search(self, query: str) -> str | None:
        self.search_calls.append(query)
        return self.search_html

    def detail(self, path: str) -> str | None:
        self.detail_calls.append(path)
        return self.detail_html

    def close(self) -> None:
        pass


@dataclass
class FakeSettings:
    fetch_concurrency: int = 2
    request_timeout_sec: float = 1.0


SEARCH_HTML = '<a class="place-link" href="/p/1">x</a>'
DETAIL_HTML = """
<html><body>
  <h1 class="place-name">테스트 카페</h1>
  <div class="place-address">서울시 강남구</div>
  <meta property="place:location:latitude" content="37.5">
  <meta property="place:location:longitude" content="127.0">
</body></html>
"""


def build(client: FakeClient, cache: FakeCache) -> Collector:
    return Collector(FakeSettings(), client, cache)  # type: ignore[arg-type]


def test_캐시_미스면_크롤링한다() -> None:
    client = FakeClient(search_html=SEARCH_HTML, detail_html=DETAIL_HTML)
    cache = FakeCache()
    collector = build(client, cache)

    poi = collector.resolve("강남역")

    assert poi is not None
    assert poi.name == "테스트 카페"
    assert len(client.search_calls) == 1
    assert cache.puts == ["강남역"]
    collector.close()


def test_캐시_적중이면_크롤링하지_않는다() -> None:
    client = FakeClient(search_html=SEARCH_HTML, detail_html=DETAIL_HTML)
    cache = FakeCache(store={"강남역": ParsedPoi(name="캐시된 곳", latitude=37.5, longitude=127.0)})
    collector = build(client, cache)

    poi = collector.resolve("강남역")

    assert poi is not None
    assert poi.name == "캐시된 곳"
    # 외부 요청이 한 번도 나가지 않아야 한다. 이것이 캐시의 목적 전부다.
    assert client.search_calls == []
    collector.close()


def test_부정_캐시면_다시_크롤링하지_않는다() -> None:
    # 해석 실패를 기억하지 않으면 같은 문자열을 주기마다 다시 때린다.
    client = FakeClient(search_html=SEARCH_HTML, detail_html=DETAIL_HTML)
    cache = FakeCache(negatives={"해석불가장소"})
    collector = build(client, cache)

    assert collector.resolve("해석불가장소") is None
    assert client.search_calls == []
    collector.close()


def test_정규화된_키로_캐시를_친다() -> None:
    # "강남역 3번 출구" 와 "강남역" 이 같은 캐시 항목을 써야 적중률이 나온다.
    client = FakeClient(search_html=SEARCH_HTML, detail_html=DETAIL_HTML)
    cache = FakeCache(store={"강남역": ParsedPoi(name="캐시된 곳", latitude=37.5, longitude=127.0)})
    collector = build(client, cache)

    poi = collector.resolve("강남역 3번 출구")

    assert poi is not None and poi.name == "캐시된 곳"
    assert client.search_calls == []
    collector.close()


def test_장소가_아닌_입력은_크롤링조차_안_한다() -> None:
    client = FakeClient()
    cache = FakeCache()
    collector = build(client, cache)

    assert collector.resolve("🎉🎉🎉") is None
    assert client.search_calls == []
    # 부정 캐시도 남기지 않는다 — 애초에 크롤링 대상이 아니므로 캐시 공간을 쓸 이유가 없다.
    assert cache.negative_puts == []
    collector.close()


def test_검색_실패는_부정_캐시로_남는다() -> None:
    client = FakeClient(search_html=None)
    cache = FakeCache()
    collector = build(client, cache)

    assert collector.resolve("어딘가") is None
    assert cache.negative_puts == ["어딘가"]
    collector.close()


def test_상세_조회_실패가_예외로_터지지_않는다() -> None:
    # 남의 서버는 언제든 느려지거나 형식을 바꾼다. 그때마다 파이프라인이 서면 안 된다.
    client = FakeClient(search_html=SEARCH_HTML, detail_html=None)
    cache = FakeCache()
    collector = build(client, cache)

    assert collector.resolve("어딘가") is None
    collector.close()


def test_좌표_없는_결과도_이름이_있으면_쓴다() -> None:
    # 지도에는 못 찍어도 목록·검색에는 쓸 수 있다.
    client = FakeClient(
        search_html=SEARCH_HTML,
        detail_html='<html><body><h1 class="place-name">좌표없는곳</h1></body></html>',
    )
    cache = FakeCache()
    collector = build(client, cache)

    poi = collector.resolve("어딘가")

    assert poi is not None
    assert poi.name == "좌표없는곳"
    assert not poi.is_mappable
    collector.close()
