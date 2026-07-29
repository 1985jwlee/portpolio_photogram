FROM python:3.12-slim AS runtime

# 의존성을 먼저 설치해 소스 변경이 레이어를 무효화하지 않게 한다.
WORKDIR /app
COPY services/poi-crawler/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY services/poi-crawler/ ./
# protobuf 생성 코드는 계약 저장소에서 온다. 서비스마다 복사하면 재생성 시점이 어긋난다.
COPY contracts/gen/python/ ./contracts_gen/

# 비루트. 컨테이너가 root 로 돌면 임의 코드 실행이 곧바로 호스트 인접 권한이 된다.
RUN useradd --system --uid 1001 app \
    && mkdir -p /msa-state && chown app:app /msa-state
USER app

VOLUME ["/msa-state"]
ENV PYTHONPATH=/app:/app/contracts_gen PYTHONUNBUFFERED=1

# HTTP 포트가 없으므로 상태 파일의 신선도를 본다 — 멈춘 프로세스도 파일은 남긴다.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["python", "main.py", "--healthcheck"]

ENTRYPOINT ["python", "main.py"]
