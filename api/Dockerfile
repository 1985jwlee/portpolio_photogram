# protobuf 생성 코드는 contracts/gen 에 있고 커밋되지 않는다. 빌드 컨텍스트는 레포 루트여야
# 한다(docker-compose 의 context: .).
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
RUN cd contracts && bun install --frozen-lockfile

FROM oven/bun:1.3-slim AS deps
WORKDIR /repo/api
COPY api/package.json api/bun.lock* ./
RUN bun install --frozen-lockfile

FROM oven/bun:1.3-slim AS build
WORKDIR /repo
COPY --from=contracts /repo/contracts ./contracts
COPY --from=deps /repo/api/node_modules ./api/node_modules
COPY api/ ./api/
# 타입체크를 이미지 빌드에 포함한다. CI 에서만 돌리면 로컬 빌드가 통과한 이미지가
# 실제로는 깨져 있을 수 있다.
RUN cd api && bunx tsc --noEmit

FROM oven/bun:1.3-slim AS runtime
WORKDIR /repo/api
ENV APP_ENV=production
ARG GIT_REVISION=unknown
ENV GIT_REVISION=${GIT_REVISION}

COPY --from=contracts --chown=bun:bun /repo/contracts/gen /repo/contracts/gen
COPY --from=contracts --chown=bun:bun /repo/contracts/node_modules /repo/contracts/node_modules
COPY --from=deps --chown=bun:bun /repo/api/node_modules ./node_modules
COPY --chown=bun:bun api/src ./src
COPY --chown=bun:bun api/package.json api/tsconfig.json ./
COPY --chown=bun:bun api/drizzle ./drizzle

# 비루트. 컨테이너가 root 로 돌면 임의 코드 실행이 곧바로 호스트 인접 권한이 된다.
USER bun

EXPOSE 4000

# curl 대신 Bun 의 fetch 를 쓴다. slim 이미지에 curl 이 없고, 헬스체크만을 위해 설치하면
# 공격 표면만 넓어진다. /health 는 의존성을 보지 않으므로 DB 순단에 재시작이 걸리지 않는다.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
    CMD bun -e "try{const r=await fetch('http://localhost:'+(process.env.PORT??4000)+'/health');process.exit(r.ok?0:1)}catch{process.exit(1)}"

CMD ["bun", "src/index.ts"]
