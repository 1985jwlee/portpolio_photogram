// 식별자 생성.
//
// 전 도메인이 UUIDv7 을 쓴다. v4 와 달리 앞부분이 밀리초 타임스탬프라 시간순으로 정렬되고,
// 그래서 B-tree 인덱스에 순차 삽입된다. v4 는 삽입 위치가 매번 흩어져 인덱스가 파편화되고
// 캐시 적중률이 떨어진다 — 행 수가 늘수록 격차가 벌어진다.
//
// 이벤트의 event_id 도 같은 이유로 UUIDv7 이다(컨슈머 중복제거 테이블의 PK).

import { singleton } from 'tsyringe'
import { v7 as uuidv7, validate as uuidValidate, version as uuidVersion } from 'uuid'

@singleton()
export class IdGenerator {
    /** 새 식별자. */
    next(): string {
        return uuidv7()
    }

    /** 정렬 가능한 커서 등에 쓰기 위해 생성 시각을 되뽑는다. */
    timestampOf(id: string): Date | null {
        if (!isUuidV7(id)) return null
        // v7 레이아웃: 상위 48비트가 유닉스 밀리초.
        const hex = id.replace(/-/g, '').slice(0, 12)
        return new Date(Number.parseInt(hex, 16))
    }
}

export function isUuid(value: unknown): value is string {
    return typeof value === 'string' && uuidValidate(value)
}

export function isUuidV7(value: unknown): value is string {
    return isUuid(value) && uuidVersion(value) === 7
}

/** 세션 식별자(jti). 토큰에 실려 나가므로 추측 불가해야 하고, 정렬될 필요는 없다. */
export function newSessionId(): string {
    return crypto.randomUUID()
}
