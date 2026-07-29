# Kafka 클라이언트가 librdkafka 를 링크하므로 CGO 가 필요하다 — 정적 바이너리 빌드가 아니다.
# 빌드 컨텍스트는 레포 루트여야 한다(contracts 모듈을 replace 로 참조).
FROM golang:1.25-alpine AS build

RUN apk add --no-cache build-base

WORKDIR /repo
COPY contracts/gen/go/ ./contracts/gen/go/
COPY services/media/go.mod services/media/go.sum ./services/media/
WORKDIR /repo/services/media
RUN go mod download

COPY services/media/ ./
# -tags musl 는 선택이 아니다. 없으면 Alpine 에 없는 glibc 심볼을 링크하고, 그 실패가
# 빌드가 아니라 런타임에 나타난다.
RUN CGO_ENABLED=1 GOOS=linux go build -tags musl -trimpath \
    -ldflags="-s -w" -o /out/media-service .

FROM alpine:3.21 AS runtime

RUN apk add --no-cache librdkafka ca-certificates tzdata \
    && addgroup -g 1001 -S app \
    && adduser -S -u 1001 -G app app

COPY --from=build /out/media-service /usr/local/bin/media-service

RUN mkdir -p /msa-state && chown app:app /msa-state
VOLUME ["/msa-state"]

USER app

# HTTP 포트가 없으므로 상태 파일의 **신선도**를 본다. 멈춘 프로세스도 파일은 남기고,
# 프로세스 생존 확인만으로는 "살아 있지만 아무것도 안 하는" 상태를 잡지 못한다.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["media-service", "-healthcheck"]

ENTRYPOINT ["media-service"]
