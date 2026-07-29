// 이벤트 인코딩/디코딩 (protobuf).
//
// 생성 코드는 contracts/gen/ts 에 있고 tsconfig 의 `@contracts/*` 로 매핑된다.
// `cd contracts && buf generate` 를 돌리지 않으면 이 import 가 해석되지 않는다 — 의도된
// 동작이다. 계약이 코드보다 먼저 존재해야 하고, 손으로 미러링한 타입은 언젠가 갈라진다.

import { singleton, inject } from 'tsyringe'
import { EventEnvelope } from '@contracts/photogram/v1/events.ts'
import type { TEventType } from '@/configs/kafka.topics.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { env } from '@/configs/configs.ts'
import { consoleLogWarning } from '@/coremodules/helper.coremodule.ts'

/** 현재 프로듀서가 내보내는 스키마 버전. 파괴적 변경 시에만 올린다. */
export const EVENT_SCHEMA_VERSION = 1

/** oneof 필드명. contracts/topics.json 의 envelopeField 와 일치한다. */
export type TEnvelopeField =
    | 'postCreated' | 'postDeleted'
    | 'mediaUploaded' | 'mediaProcessed' | 'imagingCompleted'
    | 'socialFollowed' | 'socialUnfollowed'
    | 'engagementLiked' | 'engagementCommented'
    | 'notificationRequested' | 'poiResolved'

const FIELD_BY_EVENT: Record<TEventType, TEnvelopeField> = {
    POST_CREATED: 'postCreated',
    POST_DELETED: 'postDeleted',
    MEDIA_UPLOADED: 'mediaUploaded',
    MEDIA_PROCESSED: 'mediaProcessed',
    IMAGING_COMPLETED: 'imagingCompleted',
    SOCIAL_FOLLOWED: 'socialFollowed',
    SOCIAL_UNFOLLOWED: 'socialUnfollowed',
    ENGAGEMENT_LIKED: 'engagementLiked',
    ENGAGEMENT_COMMENTED: 'engagementCommented',
    NOTIFICATION_REQUESTED: 'notificationRequested',
    POI_RESOLVED: 'poiResolved',
}

@singleton()
export class EventCodec {
    constructor(@inject(IdGenerator) private readonly idgen: IdGenerator) {}

    /**
     * 봉투를 만든다.
     *
     * eventId 는 UUIDv7 이다. 컨슈머측 중복제거 테이블의 PK 로 쓰이므로 시간순 정렬이
     * 필요하다 — v4 를 쓰면 그 인덱스가 파편화되어 테이블이 커질수록 조회가 나빠진다.
     */
    build<T extends object>(eventType: TEventType, payload: T, traceId: string): EventEnvelope {
        return EventEnvelope.create({
            meta: {
                eventId: this.idgen.next(),
                occurredAt: new Date(),
                producer: env.serviceName,
                traceId,
                version: EVENT_SCHEMA_VERSION,
            },
            [FIELD_BY_EVENT[eventType]]: payload,
        } as never)
    }

    encode(envelope: EventEnvelope): Uint8Array {
        return EventEnvelope.encode(envelope).finish()
    }

    /** 디코드 실패는 예외가 아니라 null 로 돌려준다 — 호출부가 DLQ 로 보내야 하기 때문이다. */
    decode(bytes: Uint8Array): EventEnvelope | null {
        try {
            return EventEnvelope.decode(bytes)
        } catch {
            return null
        }
    }

    /**
     * 버전 게이트.
     *
     * 모르는 버전은 처리하지 않는다. protobuf 는 타입만 호환되면 파싱에 성공하므로,
     * 신버전 메시지를 구버전 코드가 받아도 에러 없이 "일부 필드가 비어 있는" 것처럼 보인다.
     * 조용히 잘못 해석하는 것보다 DLQ 에 쌓아두고 알아채는 편이 낫다.
     */
    isSupported(envelope: EventEnvelope): boolean {
        const version = envelope.meta?.version ?? 0
        if (version > EVENT_SCHEMA_VERSION) {
            consoleLogWarning('상위 버전 이벤트 — 처리하지 않음', {
                eventId: envelope.meta?.eventId,
                version,
                supported: EVENT_SCHEMA_VERSION,
            })
            return false
        }
        return true
    }

    /** 봉투에서 실제로 채워진 oneof 필드명을 얻는다. */
    payloadField(envelope: EventEnvelope): TEnvelopeField | null {
        for (const field of Object.values(FIELD_BY_EVENT)) {
            if ((envelope as unknown as Record<string, unknown>)[field] !== undefined) return field
        }
        return null
    }
}
