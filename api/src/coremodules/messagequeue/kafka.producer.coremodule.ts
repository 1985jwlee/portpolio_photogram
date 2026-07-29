// Kafka 프로듀서.
//
// 도메인 코드는 이 클래스를 직접 부르지 않는다 — 아웃박스에 적고, 릴레이가 여기로 보낸다.
// 이 클래스는 릴레이의 발행 경로이자, 아웃박스가 필요 없는 경우(재시도 도구 등)의 통로다.

import { singleton, inject } from 'tsyringe'
import { Kafka, CompressionTypes, Partitioners, type Producer } from 'kafkajs'
import { env } from '@/configs/configs.ts'
import { EventCodec } from './event.codec.ts'
import { consoleLog, consoleLogError } from '@/coremodules/helper.coremodule.ts'
import type { EventEnvelope } from '@contracts/photogram/v1/events.ts'

@singleton()
export class KafkaProducerHelper {
    private readonly producer: Producer
    private connected = false

    constructor(@inject(EventCodec) private readonly codec: EventCodec) {
        const kafka = new Kafka({
            clientId: env.kafka.clientId,
            brokers: env.kafka.brokers,
            retry: { retries: 3, initialRetryTime: 200 },
        })
        this.producer = kafka.producer({
            createPartitioner: Partitioners.DefaultPartitioner,
            allowAutoTopicCreation: false,
            // 브로커측 프로듀서 재시도 중복 제거. 이게 없으면 네트워크 재시도가 그대로
            // 중복 메시지가 되고, 컨슈머측 중복제거에만 의존하게 된다.
            idempotent: true,
        })
    }

    async connect(): Promise<void> {
        if (this.connected) return
        await this.producer.connect()
        this.connected = true
        consoleLog('Kafka 프로듀서 연결', { brokers: env.kafka.brokers })
    }

    /**
     * 발행. 성공 여부를 boolean 으로 돌려준다 — 예외를 던지면 릴레이 루프가 배치 중간에
     * 끊겨 나머지 행이 다음 주기까지 밀린다.
     */
    async publish(topic: string, envelope: EventEnvelope, partitionKey: string | null): Promise<boolean> {
        try {
            await this.connect()
            await this.producer.send({
                topic,
                // 계약값(contracts/topics.json .compression). 프로듀서마다 다르게 고르면
                // 어떤 언어의 컨슈머가 못 푸는 조합이 생긴다 — 실제로 Go 의 snappy 를
                // 이 서비스의 컨슈머가 풀지 못해 크래시했다.
                compression: CompressionTypes.GZIP,
                messages: [{
                    key: partitionKey,
                    value: Buffer.from(this.codec.encode(envelope)),
                    headers: {
                        // 헤더에 중복 기재한다. 컨슈머가 페이로드를 디코드하기 전에
                        // 필터링·라우팅할 수 있고, DLQ 에 쌓인 메시지를 디코드 없이 분류할 수 있다.
                        'event-id': envelope.meta?.eventId ?? '',
                        'trace-id': envelope.meta?.traceId ?? '',
                        'schema-version': String(envelope.meta?.version ?? 0),
                    },
                }],
            })
            return true
        } catch (error) {
            consoleLogError('Kafka 발행 실패', error, { topic })
            return false
        }
    }

    async disconnect(): Promise<void> {
        if (!this.connected) return
        await this.producer.disconnect()
        this.connected = false
    }
}
