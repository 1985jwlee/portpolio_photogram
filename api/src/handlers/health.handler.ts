// 헬스 엔드포인트.
//
// 두 개로 나눈다. 답하는 질문이 다르기 때문이다.
//   /health  liveness — 프로세스가 살아 있는가. 의존성을 보지 않는다. 오케스트레이터가
//            실패 시 재시작하므로, 여기서 DB 를 확인하면 DB 순단이 전 인스턴스 재시작
//            루프가 되어 장애를 키운다.
//   /ready   readiness — 트래픽을 받을 수 있는가. 의존성을 본다. 실패하면 로드밸런서에서
//            빠질 뿐 죽지는 않는다.

import { Elysia } from 'elysia'
import { container } from '@/di.ts'
import { PostgresConnect } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { WebSocketService } from '@/modules/websocket/websocket.service.ts'
import { env } from '@/configs/configs.ts'

export function healthHandler() {
    const startedAt = Date.now()

    return new Elysia()
        .get('/health', () => ({
            status: 'ok',
            service: env.serviceName,
            environment: env.appEnv,
            uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        }))

        .get('/ready', async ({ set }) => {
            const [postgres, redis] = await Promise.all([
                container.resolve(PostgresConnect).ping(),
                container.resolve(RedisCacheManager).ping(),
            ])

            const ready = postgres && redis
            if (!ready) set.status = 503

            return {
                status: ready ? 'ready' : 'degraded',
                checks: { postgres, redis },
                websocketConnections: container.resolve(WebSocketService).connectionCount(),
            }
        })
}
