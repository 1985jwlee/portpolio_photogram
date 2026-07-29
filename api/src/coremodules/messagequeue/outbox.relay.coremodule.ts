// 트랜잭셔널 아웃박스 릴레이.
//
// 도메인 쓰기는 이벤트 행을 같은 트랜잭션에 남기고 끝난다. 이 릴레이가 그 행을 읽어 Kafka 로
// 보낸다. 인라인 발행이 아닌 이유는 답이 없는 실패가 둘이기 때문이다 — 커밋 후 브로커 장애면
// 이벤트가 사라지고, 발행 후 커밋 실패면 존재하지 않는 게시물을 announce 한다.
//
// 대가는 "적어도 한 번" 이다. 컨슈머가 event_id 로 중복을 걸러내는 것이 전제다.

import { singleton, inject } from 'tsyringe'
import { EventEnvelope } from '@contracts/photogram/v1/events.ts'
import { OutboxRepository } from '@/coremodules/database/postgres.database.ts'
import { KafkaProducerHelper } from './kafka.producer.coremodule.ts'
import { DBResultCodes } from '@/dto/dto.responsecode.ts'
import { env } from '@/configs/configs.ts'
import { consoleLog, consoleLogError, consoleLogWarning } from '@/coremodules/helper.coremodule.ts'

@singleton()
export class OutboxRelay {
    private timer: ReturnType<typeof setInterval> | null = null
    private running = false
    private stopped = false

    constructor(
        @inject(OutboxRepository) private readonly outbox: OutboxRepository,
        @inject(KafkaProducerHelper) private readonly producer: KafkaProducerHelper,
    ) {}

    /** 연속 실패 횟수. 백오프 폭을 정한다. */
    private failures = 0
    /** 남은 스킵 주기 수. */
    private skipTicks = 0

    /** 최대 백오프. 이 이상 늘리면 상류 복구 후 재개가 눈에 띄게 늦어진다. */
    private static readonly MAX_SKIP_TICKS = 60

    private onSuccess(): void {
        if (this.failures > 0) consoleLog('아웃박스 릴레이 복구', { 이전실패: this.failures })
        this.failures = 0
        this.skipTicks = 0
    }

    private onFailure(): void {
        this.failures += 1
        // 지수 백오프. 1,2,4,8… 주기를 건너뛴다.
        this.skipTicks = Math.min(2 ** Math.min(this.failures, 6), OutboxRelay.MAX_SKIP_TICKS)
        // 첫 실패와 이후 배가되는 지점에서만 남긴다.
        if ((this.failures & (this.failures - 1)) === 0) {
            consoleLogWarning('아웃박스 릴레이 실패 — 백오프', {
                연속실패: this.failures, 다음시도까지주기: this.skipTicks,
            })
        }
    }

    start(): void {
        if (this.timer) return
        this.timer = setInterval(() => void this.tick(), env.outbox.relayIntervalMs)
        // 프로세스 종료를 막지 않도록 unref. 릴레이 하나 때문에 컨테이너가 안 죽는 상황을 피한다.
        this.timer.unref?.()
        consoleLog('아웃박스 릴레이 시작', { intervalMs: env.outbox.relayIntervalMs })
    }

    async stop(): Promise<void> {
        this.stopped = true
        if (this.timer) clearInterval(this.timer)
        this.timer = null
        // 진행 중인 배치를 잠시 기다린다. 발행 직후 markSent 전에 죽으면 그 이벤트가
        // 다음 기동에서 재발행된다 — 중복제거가 있어 안전하지만 굳이 만들 필요는 없다.
        const deadline = Date.now() + 3000
        while (this.running && Date.now() < deadline) await Bun.sleep(50)
    }

    /**
     * 한 주기.
     *
     * 재진입을 막는다. 발행이 주기보다 오래 걸리면 타이머가 겹쳐 호출되고, 같은 행을 두 번
     * 집으려는 경합이 생긴다(SKIP LOCKED 가 막아주지만 불필요한 부하다).
     */
    private async tick(): Promise<void> {
        if (this.running || this.stopped) return
        this.running = true
        try {
            // 백오프 중이면 이번 주기를 건너뛴다. 상류(DB·브로커)가 죽었을 때 500ms 마다
            // 같은 오류를 남기면 로그가 초당 두 줄씩 쌓여 진짜 신호를 덮는다.
            if (this.skipTicks > 0) { this.skipTicks -= 1; return }

            const claimed = await this.outbox.claimPending(env.outbox.relayBatchSize)
            if (claimed.code === DBResultCodes.EMPTY) { this.onSuccess(); return }
            if (claimed.code !== DBResultCodes.SUCCESS || !claimed.data) { this.onFailure(); return }
            this.onSuccess()

            for (const row of claimed.data) {
                if (this.stopped) break

                const envelope = this.decodeRow(row.payload)
                if (!envelope) {
                    // 디코드 불가 = 코드가 바뀌었거나 손상된 행. 재시도해도 같은 결과이므로
                    // 시도 예산을 태워 FAILED 로 보낸다.
                    await this.outbox.markAttemptFailed(row.id, '봉투 디코드 실패', 1)
                    continue
                }

                const sent = await this.producer.publish(row.topic, envelope, row.partitionKey)
                if (sent) {
                    await this.outbox.markSent(row.id)
                } else {
                    await this.outbox.markAttemptFailed(row.id, '브로커 발행 실패', env.outbox.maxAttempts)
                    // 브로커가 죽었으면 배치의 나머지도 전부 실패한다. 남은 행을 시도해
                    // attempts 를 함께 소진시키는 대신 다음 주기로 미룬다.
                    consoleLogWarning('발행 실패로 이번 배치 중단', { topic: row.topic })
                    break
                }
            }
        } catch (error) {
            consoleLogError('아웃박스 릴레이 주기 실패', error)
        } finally {
            this.running = false
        }
    }

    /**
     * 아웃박스에는 protobuf 바이트를 base64 로 저장한다.
     *
     * JSON 으로 저장했다가 발행 시 protobuf 로 바꾸면, 저장 시점과 발행 시점의 스키마가
     * 달라질 수 있다(배포 중 롤링 업데이트). 인코딩된 바이트를 그대로 보관하면 아웃박스에
     * 들어간 순간의 계약이 그대로 나간다.
     */
    private decodeRow(payload: unknown): EventEnvelope | null {
        try {
            const encoded = (payload as { b64?: string }).b64
            if (!encoded) return null
            return EventEnvelope.decode(Buffer.from(encoded, 'base64'))
        } catch {
            return null
        }
    }
}

/** 아웃박스 저장용 직렬화. 도메인 서비스가 append 할 때 사용한다. */
export function toOutboxPayload(envelope: EventEnvelope): { b64: string } {
    return { b64: Buffer.from(EventEnvelope.encode(envelope).finish()).toString('base64') }
}
