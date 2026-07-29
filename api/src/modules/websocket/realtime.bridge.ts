// 실시간 브리지 — Redis Pub/Sub → WebSocket.
//
// notification-service(C#) 가 알림 행을 Postgres 에 커밋한 뒤 Redis 채널로 발행한다.
// 이 브리지가 그것을 받아 연결된 소켓으로 밀어 넣는다.
//
// 왜 Kafka 가 아닌가: 연결되지 않은 클라이언트에게 푸시는 무의미하다. 알림 행은 이미
// 내구적으로 저장돼 있고 다음 조회에서 보인다. 이 마지막 한 홉에 Kafka 를 쓰면 아무도
// 소비하지 않는 내구성과 사용자 수만큼의 파티션 문제를 함께 얻는다.

import { singleton, inject } from 'tsyringe'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { RedisSchema } from '@/configs/kafka.topics.ts'
import { WebSocketService } from './websocket.service.ts'
import { BASE_WS_TOPICS } from './websocket.topics.ts'
import { consoleLog, consoleLogError, consoleLogWarning } from '@/coremodules/helper.coremodule.ts'

interface RealtimeMessage {
    topic: string
    payload: unknown
    /** 미읽음 배지를 함께 갱신할 때 실린다. */
    unreadCount?: number
}

@singleton()
export class RealtimeBridge {
    private started = false

    constructor(
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(WebSocketService) private readonly sockets: WebSocketService,
    ) {}

    /**
     * 패턴 구독으로 전 사용자 채널을 한 번에 듣는다.
     *
     * 사용자마다 SUBSCRIBE 하면 접속·해제마다 Redis 명령이 오가고, 동시접속 수만큼 구독이
     * 쌓인다. 패턴 하나면 그 비용이 사라지는 대신 이 인스턴스에 없는 사용자의 메시지도
     * 도착하는데, sendToUser 가 0을 돌려주며 조용히 버린다.
     */
    async start(): Promise<void> {
        if (this.started) return
        this.started = true

        const pattern = RedisSchema.realtimePattern()
        await this.cache.subscriber.psubscribe(pattern)
        consoleLog('실시간 브리지 시작', { pattern })

        this.cache.subscriber.on('pmessage', (_pattern, channel, raw) => {
            const userId = channel.slice(channel.lastIndexOf(':') + 1)
            if (!userId) return

            let message: RealtimeMessage
            try {
                message = JSON.parse(raw) as RealtimeMessage
            } catch {
                // 잘못된 프레임 하나가 브리지를 죽이면 안 된다.
                consoleLogWarning('실시간 메시지 파싱 실패 — 폐기', { channel })
                return
            }

            const delivered = this.sockets.sendToUser(userId, message.topic, message.payload)

            // 미읽음 배지는 알림과 별도 토픽이다. 알림 목록을 열지 않아도 숫자만 갱신되어야
            // 하고, 두 관심사를 한 메시지에 묶으면 클라이언트가 목록을 재조회하게 된다.
            if (message.unreadCount !== undefined) {
                this.sockets.sendToUser(userId, BASE_WS_TOPICS.UNREAD_COUNT, { count: message.unreadCount })
            }

            if (delivered === 0) {
                // 정상 상황이다 — 오프라인 사용자거나 다른 인스턴스에 붙어 있다.
                consoleLog('실시간 전달 대상 없음', { userId, topic: message.topic })
            }
        })

        this.cache.subscriber.on('error', (error) => consoleLogError('실시간 브리지', error))
    }

    async stop(): Promise<void> {
        if (!this.started) return
        this.started = false
        await this.cache.subscriber.punsubscribe(RedisSchema.realtimePattern()).catch(() => undefined)
    }
}
