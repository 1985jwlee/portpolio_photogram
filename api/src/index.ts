// 엔트리포인트.
//
// import 순서가 의미를 갖는다: reflect-metadata 가 데코레이터를 쓰는 어떤 클래스보다 먼저
// 로드되어야 한다. 아래로 내리면 DI 메타데이터가 비어 런타임에 해석이 실패한다.

import 'reflect-metadata'

import { Elysia } from 'elysia'
import { cors } from '@elysiajs/cors'
import { swagger } from '@elysiajs/swagger'

import { env, validateEnv } from '@/configs/configs.ts'
import { TOPICS } from '@/configs/kafka.topics.ts'
import { configureContainer, container } from '@/di.ts'
import { healthHandler } from '@/handlers/health.handler.ts'
import { AuthController } from '@/modules/auth/auth.controller.ts'
import { UserController } from '@/modules/user/user.controller.ts'
import { PostController } from '@/modules/post/post.controller.ts'
import { MediaController } from '@/modules/media/media.controller.ts'
import { CommentController } from '@/modules/comment/comment.controller.ts'
import { FeedController } from '@/modules/feed/feed.controller.ts'
import { NotificationController } from '@/modules/notification/notification.controller.ts'
import { WebSocketController } from '@/modules/websocket/websocket.controller.ts'
import { RealtimeBridge } from '@/modules/websocket/realtime.bridge.ts'
import { OutboxRelay } from '@/coremodules/messagequeue/outbox.relay.coremodule.ts'
import { KafkaConsumerHelper } from '@/coremodules/messagequeue/kafka.consumer.coremodule.ts'
import { DBResultCodes } from '@/dto/dto.responsecode.ts'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { KafkaProducerHelper } from '@/coremodules/messagequeue/kafka.producer.coremodule.ts'
import { PostMediaRepository } from '@/coremodules/database/postgres.database.ts'
import { PostgresConnect } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { WebSocketService } from '@/modules/websocket/websocket.service.ts'
import { BASE_WS_TOPICS } from '@/modules/websocket/websocket.topics.ts'
import { consoleLog, consoleLogError } from '@/coremodules/helper.coremodule.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'

validateEnv()
configureContainer()

const app = new Elysia()
    .onError(({ error, code, set }) => {
        // 검증 실패도 같은 봉투로 돌려준다. 클라이언트가 처리해야 할 응답 형태를 하나로 유지한다.
        if (code === 'VALIDATION') {
            set.status = 200
            return { code: ResponseCodes.INVALID_REQUEST_DATA }
        }
        consoleLogError('처리되지 않은 요청 오류', error)
        set.status = 200
        return { code: ResponseCodes.INTERNAL_ERROR }
    })
    .use(cors({
        // 브라우저는 BFF(Next.js) 를 통해서만 들어오므로 origin 은 좁게 유지한다.
        // credentials 를 켠 상태에서 origin 을 넓히면 CSRF 표면이 그대로 열린다.
        origin: env.publicOrigin,
        credentials: true,
    }))
    .use(healthHandler())

if (env.features.swagger) {
    app.use(swagger({ path: '/docs', documentation: { info: { title: 'Photogram API', version: '1.0.0' } } }))
}

app.use(container.resolve(AuthController).routes())
app.use(container.resolve(UserController).routes())
app.use(container.resolve(PostController).routes())
app.use(container.resolve(MediaController).routes())
app.use(container.resolve(CommentController).routes())
app.use(container.resolve(FeedController).routes())
app.use(container.resolve(NotificationController).routes())
app.use(container.resolve(WebSocketController).routes())

// ------------------------------------------------------------ 백그라운드 기동

// 기동 시 마이그레이션을 적용한다. C# 서비스들과 같은 정책이다 — 단일 인스턴스 배포를
// 전제로 하며, 다중 인스턴스로 가면 배포 파이프라인의 별도 단계로 빼야 한다.
//
// 실패하면 기동을 중단한다. 스키마가 없는 채로 뜨면 헬스체크는 통과하는데 모든 쓰기가
// 11000 으로 떨어지고, 원인은 요청 로그를 뒤져야만 드러난다.
try {
    await migrate(container.resolve(PostgresConnect).db, { migrationsFolder: './drizzle' })
    consoleLog('마이그레이션 적용 완료')
} catch (e) {
    consoleLogError('마이그레이션 실패 — 기동 중단', e)
    process.exit(1)
}

const outboxRelay = container.resolve(OutboxRelay)
outboxRelay.start()

const realtimeBridge = container.resolve(RealtimeBridge)
void realtimeBridge.start().catch((e: unknown) => consoleLogError('실시간 브리지 기동 실패', e))

// 인바운드 이벤트 소비: 미디어 처리 완료를 게시물 상태에 반영한다.
const consumer = container.resolve(KafkaConsumerHelper)
const postMedia = container.resolve(PostMediaRepository)
const sockets = container.resolve(WebSocketService)

void consumer.start([TOPICS.MEDIA_PROCESSED, TOPICS.IMAGING_COMPLETED, TOPICS.POI_RESOLVED], async (envelope, eventType) => {
    if (eventType !== 'MEDIA_PROCESSED') return

    const payload = envelope.mediaProcessed
    if (!payload?.mediaId) return

    // 실패도 결과다. FAILED 를 무시하면 게시물이 PENDING_MEDIA 에 영구히 머물고
    // 작성자는 느린 건지 깨진 건지 알 수 없다.
    if (payload.status !== 1 /* READY */) {
        consoleLog('미디어 처리 실패', { mediaId: payload.mediaId, reason: payload.failureReason })
        return
    }

    const variants = payload.variants.map((v) => ({
        kind: (['THUMB', 'SMALL', 'MEDIUM', 'LARGE'][v.kind - 1] ?? 'MEDIUM') as 'THUMB' | 'SMALL' | 'MEDIUM' | 'LARGE',
        url: `${env.storage.publicBaseUrl}/${v.objectKey}`,
        width: v.width,
        height: v.height,
    }))

    const result = await postMedia.markReady(payload.mediaId, variants)

    // 아직 게시물이 없다 — 처리가 사용자의 "게시" 보다 빨랐다. 결과를 대기 기록에 붙여두면
    // 게시물 작성이 그것을 집어 곧바로 READY 로 넣는다. 여기서 버리면 그 게시물은
    // PENDING_MEDIA 에 영구히 남는다.
    if (result.code === DBResultCodes.NOT_FOUND) {
        const parked = await container.resolve(RedisCacheManager).attachMediaVariants(payload.mediaId, variants)
        consoleLog('게시물보다 처리가 먼저 도착 — 결과 보관', { mediaId: payload.mediaId, parked })
        return
    }

    // 마지막 미디어가 준비되면 작성자에게 즉시 알린다. 폴링 없이 PENDING → PUBLISHED
    // 전이가 화면에 반영된다.
    if (result.data?.allReady && payload.ownerId) {
        sockets.sendToUser(payload.ownerId, BASE_WS_TOPICS.POST_READY, { postId: result.data.postId })
    }
}).catch((e: unknown) => consoleLogError('Kafka 컨슈머 기동 실패', e))

app.listen({ port: env.port, hostname: '0.0.0.0' })
consoleLog('api 기동', { port: env.port, environment: env.appEnv })

// -------------------------------------------------------------- 우아한 종료
//
// 순서: 새 요청 차단 → 인플라이트 소진 → 연결 해제. DB 를 먼저 닫으면 아직 끝나지 않은
// 핸들러가 전부 실패하며 종료 로그가 에러로 뒤덮인다.

let shuttingDown = false
async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    consoleLog('종료 시작', { signal })

    const deadline = setTimeout(() => {
        consoleLogError('우아한 종료 시간 초과 — 강제 종료', new Error('shutdown timeout'))
        process.exit(1)
    }, 25_000)

    try {
        await app.stop()
        await consumer.stop()
        await outboxRelay.stop()
        await realtimeBridge.stop()
        await container.resolve(KafkaProducerHelper).disconnect()
        await container.resolve(RedisCacheManager).close()
        await container.resolve(PostgresConnect).close()
        consoleLog('종료 완료')
    } catch (error) {
        consoleLogError('종료 중 오류', error)
    } finally {
        clearTimeout(deadline)
        process.exit(0)
    }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

export type App = typeof app
