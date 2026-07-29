# 빌드 컨텍스트는 레포 루트다. web 이 packages/client-core 를 워크스페이스로 참조한다.

FROM oven/bun:1.3-slim AS deps
WORKDIR /repo
# 워크스페이스 해석에 루트 package.json 과 참조되는 패키지의 매니페스트가 모두 필요하다.
COPY package.json bun.lock* ./
COPY packages/client-core/package.json ./packages/client-core/
COPY web/package.json ./web/
COPY api/package.json ./api/
COPY mobile/package.json ./mobile/
COPY contracts/package.json ./contracts/
RUN bun install --frozen-lockfile

FROM oven/bun:1.3-slim AS build
WORKDIR /repo
COPY --from=deps /repo/node_modules ./node_modules
# 워크스페이스마다 자기 node_modules 를 갖는다. bun 은 버전이 갈리는 패키지를 루트로
# 끌어올리지 않으므로, 루트만 복사하면 next·react 가 통째로 빠진다.
COPY --from=deps /repo/web/node_modules ./web/node_modules
COPY --from=deps /repo/packages/client-core/node_modules ./packages/client-core/node_modules
COPY packages/client-core ./packages/client-core
COPY web ./web

ENV NEXT_TELEMETRY_DISABLED=1
# 명시한다. 셸에 NODE_ENV=development 가 떠 있으면 next build 가 pages 라우터의 오류
# 문서를 끌어들여 정적 생성에서 깨진다. deps 단계 이후라 devDependencies 설치에는 영향 없다.
ENV NODE_ENV=production
# 타입체크를 이미지 빌드에 포함한다. CI 에서만 돌리면 로컬 빌드로 만든 이미지가 실제로는
# 깨져 있을 수 있다.
RUN cd web && bunx tsc --noEmit && bun run build

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
# standalone 서버는 HOSTNAME 을 그대로 바인딩 주소로 쓴다. Docker 가 컨테이너 ID 를
# HOSTNAME 에 넣어 두므로, 명시하지 않으면 그 인터페이스에만 붙어 127.0.0.1 조차 거부한다.
ENV HOSTNAME=0.0.0.0
ARG GIT_REVISION=unknown
ENV GIT_REVISION=${GIT_REVISION}

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

# output: 'standalone' 은 실제로 쓰이는 모듈만 담은 서버 번들을 만든다. 런타임 이미지에
# 빌드 도구도 전체 의존성 트리도 들어가지 않는다.
COPY --from=build --chown=nextjs:nodejs /repo/web/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /repo/web/.next/static ./web/.next/static
COPY --from=build --chown=nextjs:nodejs /repo/web/public ./web/public

USER nextjs
EXPOSE 3000

# /api/healthz 는 백엔드를 호출하지 않는다. 여기서 백엔드까지 확인하면 api 순단이
# 멀쩡한 웹 컨테이너의 재시작으로 이어진다.
HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "web/server.js"]
