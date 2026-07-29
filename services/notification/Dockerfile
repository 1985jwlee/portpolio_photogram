# 빌드 컨텍스트는 레포 루트다. csproj 가 contracts/gen/csharp 을 링크로 포함한다.

# 코드젠은 빌드 *전* 단계다(`make contracts`). buf 원격 플러그인은 BSR 호출이라 네트워크와
# 신뢰 가능한 TLS 체인이 필요한데, 이미지 빌드에서 그것을 보장할 수 없다. 대신 생성물이
# 현재 .proto 에서 나온 것인지 검증한다 — stale 생성 코드가 조용히 이미지에 구워지는 것이
# 이 배치의 유일한 위험이므로 그것만 막는다.
FROM oven/bun:1.3-slim AS contracts
WORKDIR /repo
COPY contracts/ ./contracts/
RUN test -f contracts/gen/.proto-hash || { echo "생성 코드 없음 — 호스트에서 'make contracts' 실행"; exit 1; } \
 && actual="$(find contracts/proto -name '*.proto' -type f | LC_ALL=C sort | xargs cat | sha256sum | cut -d' ' -f1)" \
 && test "$actual" = "$(cat contracts/gen/.proto-hash)" \
    || { echo ".proto 가 바뀌었는데 생성 코드가 낡았다 — 'make contracts' 실행"; exit 1; }

FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine AS build
WORKDIR /repo

COPY --from=contracts /repo/contracts/gen/csharp ./contracts/gen/csharp
COPY services/notification/Photogram.Notification/*.csproj ./services/notification/Photogram.Notification/
# 복원을 소스 복사보다 먼저 한다. 코드 변경이 NuGet 복원 레이어를 무효화하지 않는다.
RUN dotnet restore services/notification/Photogram.Notification/Photogram.Notification.csproj

COPY services/notification/Photogram.Notification/ ./services/notification/Photogram.Notification/
RUN dotnet publish services/notification/Photogram.Notification/Photogram.Notification.csproj \
    -c Release -o /out --no-restore

# aspnet 이미지를 쓴다. 이 서비스는 워커이면서 내부 조회 API 를 겸하므로 ASP.NET Core
# 공유 프레임워크가 필요하다 — runtime 이미지로는 "No frameworks were found" 로 죽는다.
FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine AS runtime
WORKDIR /app

# Confluent.Kafka 가 librdkafka 네이티브 라이브러리를 링크한다. Alpine 에서는
# 이것 없이 런타임에 DllNotFoundException 이 난다 — 빌드는 통과하므로 발견이 늦다.
# 비루트 사용자는 만들지 않는다 — .NET 10 알파인 이미지가 `app` 사용자를 이미 내장하고
# 있어 재생성이 "user in use" 로 실패한다. 내장 사용자를 그대로 쓴다.
RUN apk add --no-cache librdkafka icu-libs \
    && mkdir -p /msa-state && chown app:app /msa-state

# 전역화를 켠다. 알림 미리보기가 텍스트 요소 단위로 잘리는데(이모지 보존),
# InvariantGlobalization 이면 StringInfo 가 제대로 동작하지 않는다.
ENV DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=false

COPY --from=build --chown=app:app /out ./

VOLUME ["/msa-state"]
USER app

# HTTP 포트가 없으므로 상태 파일의 신선도를 본다 — 멈춘 프로세스도 파일은 남긴다.
HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
    CMD ["dotnet", "Photogram.Notification.dll", "--healthcheck"]

ENTRYPOINT ["dotnet", "Photogram.Notification.dll"]
