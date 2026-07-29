"""HTML 파싱.

BeautifulSoup 으로 장소 정보를 뽑는다. 파싱은 남의 마크업에 의존하므로 언젠가 반드시
깨진다 — 그 전제 위에서 설계한다.

  - 실패를 예외가 아니라 부분 결과로 돌려준다. 주소를 못 찾았다고 이름까지 버릴 이유는 없다.
  - 선택자를 한 곳에 모은다. 마크업이 바뀌면 여기만 고치면 된다.
  - 좌표는 Optional 이다. 지오코딩 실패와 "적도 위 (0,0)" 을 구분하지 못하면 실패한 POI 가
    지도 한가운데에 찍힌다.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from bs4 import BeautifulSoup


@dataclass(slots=True)
class ParsedPoi:
    """파싱 결과. 필드가 비어 있을 수 있다."""

    name: str = ""
    address: str = ""
    category: str = ""
    latitude: float | None = None
    longitude: float | None = None

    @property
    def is_usable(self) -> bool:
        """지도에 표시할 수 있는 최소 조건.

        이름만 있어도 목록에는 쓸 수 있지만 지도에는 좌표가 필요하다. 호출부가 용도에 따라
        판단하도록 두 조건을 분리해 노출한다.
        """
        return bool(self.name)

    @property
    def is_mappable(self) -> bool:
        return self.latitude is not None and self.longitude is not None


#: 선택자를 한 곳에 모은다. 소스 마크업이 바뀌면 이 표만 고친다.
_SELECTORS: Final = {
    "name": ["h1.place-name", "[itemprop='name']", "h1"],
    "address": [".place-address", "[itemprop='address']", "address"],
    "category": [".place-category", "[itemprop='category']"],
}


def _first_text(soup: BeautifulSoup, selectors: list[str]) -> str:
    """선택자를 순서대로 시도해 첫 성공을 돌려준다.

    여러 후보를 두는 이유: 소스가 마크업을 조금씩 바꿔도 폴백이 있으면 즉시 깨지지 않는다.
    """
    for selector in selectors:
        element = soup.select_one(selector)
        if element:
            text = element.get_text(strip=True)
            if text:
                return text
    return ""


def _parse_coordinate(value: str | None) -> float | None:
    """좌표 문자열을 파싱한다.

    파싱 실패는 None 이다. 0.0 으로 떨어뜨리면 실패한 POI 가 (0,0) — 기니만 앞바다 —에
    찍히고, 지도에서 그것은 정상 데이터처럼 보인다.
    """
    if not value:
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None

    # 범위 검증. 소스가 잘못된 값을 주는 경우가 있고, 범위를 벗어난 좌표는 지도 라이브러리가
    # 조용히 이상한 위치로 clamp 한다.
    if not (-90.0 <= parsed <= 90.0) and not (-180.0 <= parsed <= 180.0):
        return None
    return parsed


def parse_place(html: str) -> ParsedPoi:
    """상세 페이지에서 장소 정보를 뽑는다."""
    soup = BeautifulSoup(html, "lxml")

    poi = ParsedPoi(
        name=_first_text(soup, _SELECTORS["name"]),
        address=_first_text(soup, _SELECTORS["address"]),
        category=_first_text(soup, _SELECTORS["category"]),
    )

    # 좌표는 meta 태그에 있는 경우가 많다.
    lat_meta = soup.select_one("meta[property='place:location:latitude']")
    lon_meta = soup.select_one("meta[property='place:location:longitude']")
    poi.latitude = _parse_coordinate(lat_meta.get("content") if lat_meta else None)
    poi.longitude = _parse_coordinate(lon_meta.get("content") if lon_meta else None)

    # 한쪽만 있으면 둘 다 버린다. 위도만 있는 좌표는 지도에 찍을 수 없고, 나머지를
    # 0 으로 채우면 위의 (0,0) 문제가 그대로 재현된다.
    if (poi.latitude is None) != (poi.longitude is None):
        poi.latitude = None
        poi.longitude = None

    return poi


def parse_search_results(html: str, limit: int = 5) -> list[str]:
    """검색 결과에서 상세 페이지 링크를 뽑는다."""
    soup = BeautifulSoup(html, "lxml")
    links: list[str] = []

    for anchor in soup.select("a.place-link[href]"):
        href = anchor.get("href")
        if not href:
            continue
        # 상대 경로는 호출부가 base URL 과 합친다. 여기서 합치면 파서가 설정을 알아야 한다.
        links.append(str(href))
        if len(links) >= limit:
            break

    return links
