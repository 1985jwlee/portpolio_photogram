# 운영 콘솔. 계약 타입을 참조하지 않으므로 codegen 단계가 없다 —
# 이 서비스는 Kafka 를 구독하지 않고 자기 `ops` 스키마만 읽고 쓴다.

FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine AS build
WORKDIR /repo

COPY services/ops-console/Photogram.OpsConsole/*.csproj ./services/ops-console/Photogram.OpsConsole/
RUN dotnet restore services/ops-console/Photogram.OpsConsole/Photogram.OpsConsole.csproj

COPY services/ops-console/Photogram.OpsConsole/ ./services/ops-console/Photogram.OpsConsole/
RUN dotnet publish services/ops-console/Photogram.OpsConsole/Photogram.OpsConsole.csproj \
    -c Release -o /out --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine AS runtime
WORKDIR /app

# 비루트 사용자는 만들지 않는다 — .NET 10 알파인 이미지가 `app` 사용자를 이미 내장하고
# 있어 재생성이 "user in use" 로 실패한다. 내장 사용자를 그대로 쓴다.
RUN apk add --no-cache icu-libs curl

# 심사 화면이 한국어 날짜·숫자 서식을 쓴다. invariant 모드면 전부 영어 형식으로 나온다.
ENV DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=false
ENV ASPNETCORE_URLS=http://+:8080

COPY --from=build --chown=app:app /out ./

USER app
EXPOSE 8080

# /healthz 는 의존성을 보지 않는다. DB 순단에 재시작이 걸리면 장애가 커진다.
# 준비 상태는 /readyz 가 담당하며 LB 가 그것을 본다.
HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=3 \
    CMD curl -fsS http://localhost:8080/healthz || exit 1

ENTRYPOINT ["dotnet", "Photogram.OpsConsole.dll"]
