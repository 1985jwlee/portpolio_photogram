"""설정.

pydantic-settings 로 환경변수를 한 곳에서 읽고 기동 시 1회 검증한다. 사용 시점에
os.getenv 를 흩뿌리면 오타가 "그 값을 처음 필요로 한 메시지" 에서야 드러나고, 그때는
이미 운영 중이다.
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class RunMode(StrEnum):
    """실행 모드.

    FAKE 는 OpenCV 없이 파이프라인 전체를 돌린다. 이미지 처리 라이브러리는 CI 컨테이너에서
    무겁고 플랫폼을 타는데, 정작 검증하고 싶은 것은 대개 메시징·상태 전이·오류 처리다.
    모드 전환을 DI 지점에 두면 그 부분을 인프라 없이 검증할 수 있다.
    """

    REAL = "REAL"
    FAKE = "FAKE"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="IMAGING_",
        env_file=(".env", ".env.imaging"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    service_name: str = "imaging-service"
    mode: RunMode = RunMode.REAL

    kafka_brokers: str = Field(min_length=1)
    consumer_group: str = "photogram-imaging"

    database_url: str = Field(min_length=1)

    s3_endpoint: str = "127.0.0.1:9000"
    s3_access_key: str = "photogram"
    s3_secret_key: str = "photogram"
    s3_bucket: str = "photogram"
    s3_use_ssl: bool = False

    # 동시 처리 수. OpenCV 연산은 CPU 바운드라 코어 수를 넘겨봐야 컨텍스트 스위칭만 는다.
    worker_concurrency: int = Field(default=4, ge=1, le=64)
    # 큐 상한. 무한 큐는 느린 다운스트림을 그대로 메모리 증가로 바꾼다.
    queue_size: int = Field(default=32, ge=1)

    # 원본 크기 상한(MB). 디코드 전에 적용해야 압축 폭탄을 막는다.
    max_source_mb: int = Field(default=20, ge=1, le=200)

    poll_timeout_ms: int = Field(default=500, ge=50)
    state_file_path: str = "/msa-state/imaging-service-state.json"

    @field_validator("app_env")
    @classmethod
    def _normalise_env(cls, value: str) -> str:
        return value.strip().lower()

    @model_validator(mode="after")
    def _apply_env_suffix(self) -> "Settings":
        # 개발 환경은 컨슈머 그룹을 분리한다. 같은 그룹을 쓰면 개발 인스턴스가 운영
        # 파티션을 나눠 가져가 운영 메시지를 소비해 버린다.
        if not self.is_production and not self.consumer_group.endswith("-dev"):
            object.__setattr__(self, "consumer_group", f"{self.consumer_group}-dev")
        return self

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def max_source_bytes(self) -> int:
        return self.max_source_mb * 1024 * 1024

    def topic(self, base: str) -> str:
        """환경 접미사를 붙인다. 구독·발행은 반드시 이쪽을 경유한다."""
        return base if self.is_production else f"{base}.dev"
