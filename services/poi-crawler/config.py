"""설정.

이 서비스는 Kafka 를 소비하지 않고 **발행만** 한다. 게시물의 자유 텍스트 위치를 받아
POI 정보를 크롤링하고 Redis 에 캐시한 뒤, 결과를 이벤트로 흘린다.
"""

from __future__ import annotations

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="POI_",
        env_file=(".env", ".env.poi-crawler"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    service_name: str = "poi-crawler"

    kafka_brokers: str = Field(min_length=1)
    consumer_group: str = "photogram-poi"

    redis_url: str = "redis://127.0.0.1:6379"

    #: 크롤링 대상 베이스 URL. 실제 배포에서는 사용 약관을 확인한 소스로 교체한다.
    source_base_url: str = "https://example.org/places"

    #: 지오코딩 API. 키가 없으면 좌표 없이 이름·주소만 채운다.
    geocoder_endpoint: str = ""
    geocoder_key_id: str = ""
    geocoder_key: str = ""

    #: 상세 페이지 동시 요청 수. 남의 서버를 때리는 작업이라 보수적으로 잡는다.
    fetch_concurrency: int = Field(default=3, ge=1, le=16)
    request_timeout_sec: float = Field(default=5.0, gt=0)
    #: 요청 사이 최소 간격(초). 크롤링 예절이자 차단 방지책이다.
    request_delay_sec: float = Field(default=0.5, ge=0)

    #: POI 캐시 TTL(시간). 장소 정보는 자주 바뀌지 않으므로 길게 잡는다.
    cache_ttl_hours: int = Field(default=168, ge=1)
    #: 해석 실패도 캐시한다. TTL 은 짧게 — 일시적 장애를 일주일간 기억하면 안 된다.
    negative_cache_ttl_minutes: int = Field(default=30, ge=1)

    poll_interval_sec: float = Field(default=1.0, gt=0)
    state_file_path: str = "/msa-state/poi-crawler-state.json"

    @field_validator("app_env")
    @classmethod
    def _normalise(cls, value: str) -> str:
        return value.strip().lower()

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def redis_prefix(self) -> str:
        """api 와 같은 규칙이어야 한다. 다르면 여기서 쓴 캐시를 api 가 읽지 못한다."""
        return "photogram" if self.is_production else "photogram.dev"

    @property
    def geocoder_enabled(self) -> bool:
        return bool(self.geocoder_endpoint and self.geocoder_key)

    def topic(self, base: str) -> str:
        return base if self.is_production else f"{base}.dev"
