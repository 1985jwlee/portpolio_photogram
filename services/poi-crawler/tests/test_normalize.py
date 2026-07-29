"""정규화·파싱 검증.

캐시 적중률이 여기서 결정된다. 같은 장소의 다른 표기가 다른 키를 만들면 캐시가 사실상
동작하지 않고, 그만큼 남의 서버를 반복해서 때리게 된다.
"""

from __future__ import annotations

import pytest

from normalize import cache_key, is_probably_location, normalize_location
from parser import parse_place, parse_search_results


class TestNormalize:
    def test_괄호_부연을_제거한다(self) -> None:
        assert normalize_location("스타벅스(강남대로점)") == "스타벅스"
        assert normalize_location("스타벅스（전각괄호）") == "스타벅스"

    def test_출구_표기를_제거한다(self) -> None:
        assert normalize_location("강남역 3번 출구") == "강남역"

    def test_겹친_접미사를_반복_제거한다(self) -> None:
        # "강남역 3번 출구 앞" 처럼 접미사가 겹칠 수 있다. 한 번만 제거하면 남는다.
        assert normalize_location("강남역 3번 출구 앞") == "강남역"

    def test_연속_공백을_하나로_만든다(self) -> None:
        assert normalize_location("서울   시청  ") == "서울 시청"

    def test_전각과_반각을_통일한다(self) -> None:
        # NFKC 가 없으면 눈에 같아 보이는 두 문자열이 다른 캐시 키를 만든다.
        assert normalize_location("ＡＢＣ 카페") == normalize_location("ABC 카페")

    def test_빈_입력은_빈_문자열이다(self) -> None:
        assert normalize_location("") == ""
        assert normalize_location("   ") == ""


class TestCacheKey:
    def test_같은_장소의_다른_표기가_같은_키를_만든다(self) -> None:
        # 이것이 깨지면 캐시 적중률이 바닥나고 외부 요청이 그만큼 늘어난다.
        assert cache_key("p", "강남역 3번 출구") == cache_key("p", "강남역")
        assert cache_key("p", "스타벅스(강남점)") == cache_key("p", "스타벅스")

    def test_다른_장소는_다른_키를_만든다(self) -> None:
        assert cache_key("p", "강남역") != cache_key("p", "홍대입구역")

    def test_구분자를_포함한_입력이_키를_깨뜨리지_않는다(self) -> None:
        # 위치는 사용자 입력이다. 원문을 그대로 키에 넣으면 콜론·개행이 키 공간을 오염시킨다.
        key = cache_key("photogram", "카페:테스트\n두번째줄")
        assert key.count(":") == 2, f"키에 예상 밖의 구분자가 있다: {key}"
        assert "\n" not in key

    def test_접두사가_환경을_분리한다(self) -> None:
        assert cache_key("photogram", "강남역") != cache_key("photogram.dev", "강남역")


class TestIsProbablyLocation:
    @pytest.mark.parametrize("text", ["강남역", "Seoul City Hall", "카페 온다"])
    def test_장소로_보이는_입력을_통과시킨다(self, text: str) -> None:
        assert is_probably_location(text)

    @pytest.mark.parametrize("text", ["", " ", "🎉🎉🎉", "!!!", "1"])
    def test_명백히_장소가_아닌_입력을_거른다(self, text: str) -> None:
        # 사용자는 위치 칸에 아무거나 적는다. 확실한 것만 걸러도 무의미한 외부 요청이 크게 준다.
        assert not is_probably_location(text)

    def test_과도하게_긴_입력을_거른다(self) -> None:
        assert not is_probably_location("가" * 200)


class TestParser:
    def test_장소_정보를_뽑는다(self) -> None:
        html = """
        <html><body>
          <h1 class="place-name">테스트 카페</h1>
          <div class="place-address">서울시 강남구 1-2</div>
          <div class="place-category">카페</div>
          <meta property="place:location:latitude" content="37.4979">
          <meta property="place:location:longitude" content="127.0276">
        </body></html>
        """
        poi = parse_place(html)
        assert poi.name == "테스트 카페"
        assert poi.address == "서울시 강남구 1-2"
        assert poi.latitude == pytest.approx(37.4979)
        assert poi.is_mappable

    def test_선택자_폴백이_동작한다(self) -> None:
        # 소스가 마크업을 조금 바꿔도 즉시 깨지지 않아야 한다.
        html = "<html><body><h1>폴백 이름</h1></body></html>"
        assert parse_place(html).name == "폴백 이름"

    def test_좌표가_없으면_None_이다(self) -> None:
        # 0.0 으로 떨어뜨리면 실패한 POI 가 (0,0) 에 찍히고, 지도에서는 정상처럼 보인다.
        poi = parse_place("<html><body><h1>좌표 없음</h1></body></html>")
        assert poi.latitude is None
        assert poi.longitude is None
        assert not poi.is_mappable
        # 이름만 있어도 목록에는 쓸 수 있다.
        assert poi.is_usable

    def test_한쪽_좌표만_있으면_둘_다_버린다(self) -> None:
        html = """
        <html><body><h1>반쪽 좌표</h1>
        <meta property="place:location:latitude" content="37.5">
        </body></html>
        """
        poi = parse_place(html)
        assert poi.latitude is None and poi.longitude is None

    def test_숫자가_아닌_좌표를_거른다(self) -> None:
        html = """
        <html><body><h1>깨진 좌표</h1>
        <meta property="place:location:latitude" content="N/A">
        <meta property="place:location:longitude" content="unknown">
        </body></html>
        """
        poi = parse_place(html)
        assert not poi.is_mappable

    def test_파싱_실패가_예외로_터지지_않는다(self) -> None:
        # 남의 마크업은 언젠가 깨진다. 부분 결과를 돌려주는 편이 파이프라인을 세우는 것보다 낫다.
        poi = parse_place("<html><body>아무것도 없음</body></html>")
        assert poi.name == ""
        assert not poi.is_usable

    def test_검색_결과_링크를_제한만큼_뽑는다(self) -> None:
        html = "".join(f'<a class="place-link" href="/p/{i}">x</a>' for i in range(10))
        assert len(parse_search_results(html, limit=3)) == 3
