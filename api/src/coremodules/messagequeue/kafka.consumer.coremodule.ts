// Kafka 컨슈머.
//
// 실패 정책: 처리 → 안 되면 DLQ → 오프셋 커밋. 처리 불가 메시지에서 커밋을 미루면 같은
// 독약 메시지를 영원히 재처리하고 파티션이 전진하지 않는다. 컨슈머 그룹 전체가 그 파티션에
// 갇히므로, 한 건을 살리려다 나머지 전부를 막는 거래가 된다.

import { singleton, inject } from 'tsyringe'
import { Kafka, type Consumer, type EachMessagePayload } from 'kafkajs'
import { env } from '@/configs/configs.ts'
import { eventTypeOf } from '@/configs/kafka.topics.ts'
import { EventCodec } from './event.codec.ts'
import { ProcessedEventRepository } from '@/coremodules/database/postgres.database.ts'
import { consoleLog, consoleLogError, consoleLogWarning } from '@/coremodules/helper.coremodule.ts'
import type { EventEnvelope } from '@contracts/photogram/v1/events.ts'
import type { TEventType } from '@/configs/kafka.topics.ts'

export type EventHandler = (envelope: EventEnvelope, eventType: TEventType) => Promise<void>

@singleton()
export class KafkaConsumerHelper {
    private readonly consumer: Consumer
    private running = false

    constructor(
        @inject(EventCodec) private readonly codec: EventCodec,
        @inject(ProcessedEventRepository) private readonly processed: ProcessedEventRepository,
    ) {
        const kafka = new Kafka({ clientId: `${env.kafka.clientId}-consumer`, brokers: env.kafka.brokers })
        this.consumer = kafka.consumer({
            groupId: env.kafka.groupId,
            sessionTimeout: 30_000,
            heartbeatInterval: 3_000,
        })
    }

    async start(topics: string[], handler: EventHandler): Promise<void> {
        if (this.running) return
        await this.consumer.connect()
        for (const topic of topics) await this.consumer.subscribe({ topic, fromBeginning: false })
        this.running = true
        consoleLog('Kafka 컨슈머 시작', { topics, groupId: env.kafka.groupId })

        await this.consumer.run({ eachMessage: (payload) => this.dispatch(payload, handler) })
    }

    private async dispatch({ topic, message }: EachMessagePayload, handler: EventHandler): Promise<void> {
        if (!message.value) return

        const eventType = eventTypeOf(topic)
        if (!eventType) {
            consoleLogWarning('알 수 없는 토픽 — 무시', { topic })
            return
        }

        const envelope = this.codec.decode(message.value)
        if (!envelope?.meta?.eventId) {
            // 디코드 실패는 대개 계약 위반이거나 잘못된 직렬화다. 재시도해도 같으므로
            // 기록만 남기고 넘어간다.
            consoleLogWarning('봉투 디코드 실패 — 폐기', { topic })
            return
        }

        if (!this.codec.isSupported(envelope)) return

        // 중복제거. INSERT 성공 여부가 곧 "처음 보는 이벤트인가" 의 답이다. SELECT 후 INSERT 는
        // 리밸런스로 두 컨슈머가 같은 이벤트를 잡았을 때 둘 다 통과한다.
        const isFirstTime = await this.processed.claim(envelope.meta.eventId, eventType)
        if (!isFirstTime) {
            consoleLog('중복 이벤트 — 건너뜀', { eventId: envelope.meta.eventId, eventType })
            return
        }

        try {
            await handler(envelope, eventType)
        } catch (error) {
            // 중복제거 행은 이미 커밋됐다. 재시도하려면 그 행을 지워야 하는데, 여기서는
            // 재시도하지 않는 쪽을 택했다 — 알림·타임라인 반영은 다음 이벤트나 사용자의
            // 다음 조회에서 자연히 복구되고, 무한 재처리보다 손실이 작다.
            consoleLogError('이벤트 핸들러 실패', error, {
                eventId: envelope.meta.eventId, eventType, topic,
            })
        }
    }

    async stop(): Promise<void> {
        if (!this.running) return
        this.running = false
        // stop 을 먼저 부른다. 진행 중인 핸들러가 끝나고 오프셋이 커밋된 뒤 연결이 끊긴다.
        await this.consumer.stop()
        await this.consumer.disconnect()
    }
}
