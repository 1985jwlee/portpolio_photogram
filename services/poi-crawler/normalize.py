"""위치 문자열 정규화 + 캐시 키 생성.

순수 함수다. 크롤링 결과의 품질은 대부분 여기서 결정된다 — 같은 장소를 가리키는 표기가
정규화되지 않으면 캐시가 거의 적중하지 않고, 매번 남의 서버를 때리게 된다.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata

#: 장소명에서 의미가 없는 접미사. "강남역 3번 출구" 와 "강남역" 은 같은 POI 다.
_TRAILING_NOISE = re.compile(
    r"\s*(\d+번\s*출구|근처|앞|인근|일대|부근|점|지점)\s*$"
)

#: 괄호 안 부연. "스타벅스(강남대로점)" → "스타벅스"
_PARENTHETICAL = re.compile(r"\s*[(（][^)）]*[)）]\s*")

#: 연속 공백.
_WHITESPACE = re.compile(r"\s+")


def normalize_location(raw: str) -> str:
    """위치 문자열을 정규화한다.

    빈 문자열을 돌려줄 수 있다 — 호출부는 그것을 "해석 불가" 로 다뤄야 하며, 빈 키로
    크롤링을 시도하면 소스 전체 목록을 받아오게 된다.
    """
    if not raw:
        return ""

    # NFKC 정규화. 전각 문자와 조합 문자를 통일하지 않으면 눈에 같아 보이는 두 문자열이
    # 다른 캐시 키를 만든다.
    text = unicodedata.normalize("NFKC", raw).strip()

    text = _PARENTHETICAL.sub(" ", text)

    # 접미사는 반복 제거한다. "강남역 3번 출구 앞" 처럼 겹칠 수 있다.
    previous = None
    while previous != text:
        previous = text
        text = _TRAILING_NOISE.sub("", text).strip()

    text = _WHITESPACE.sub(" ", text).strip()
    return text


def cache_key(prefix: str, location: str) -> str:
    """캐시 키.

    원문이 아니라 해시를 쓴다. 위치 문자열은 사용자 입력이라 길이 제한이 없고 개행·콜론 같은
    구분자를 포함할 수 있는데, 그대로 키에 넣으면 키 공간이 오염되고 Redis 명령이 깨진다.
    """
    normalised = normalize_location(location)
    digest = hashlib.sha256(normalised.encode("utf-8")).hexdigest()[:32]
    return f"{prefix}:poi:{digest}"


def is_probably_location(text: str) -> bool:
    """크롤링을 시도할 가치가 있는지 판단한다.

    사용자는 위치 칸에 "오늘 최고 🎉" 같은 것도 적는다. 명백히 장소가 아닌 것을 걸러내면
    무의미한 외부 요청이 크게 줄어든다. 완벽할 필요는 없고, 확실한 것만 거른다.
    """
    normalised = normalize_location(text)
    if len(normalised) < 2 or len(normalised) > 100:
        return False

    # 문자(letter)가 하나도 없으면 장소명이 아니다. 이모지만 있는 경우가 여기 걸린다.
    if not any(unicodedata.category(ch).startswith("L") for ch in normalised):
        return False

    return True
