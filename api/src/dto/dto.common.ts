// 전 계층 공통 반환 규격과 공용 타입.

import { t } from 'elysia'
import { ResponseCodes } from './dto.responsecode.ts'

/** 모든 계층이 반환하는 단일 형태. */
export interface ApiResult<T = unknown> {
    code: ResponseCodes
    data?: T
}

export const TApiEnvelope = t.Object({
    code: t.Number({ description: 'ResponseCodes 값. 0 이면 성공.' }),
    data: t.Optional(t.Unknown()),
})

/**
 * 사용자 역할.
 *
 * USER 가 SNS 본연의 기능(게시·팔로우·댓글)을 전부 갖는 기본 역할이다. MODERATOR/ADMIN 은
 * 운영 표면(ops-console)용이며 SNS 화면의 권한을 넓히지 않는다 — 운영 권한과 서비스 권한을
 * 같은 축에 두면 "운영자니까 남의 비공개 계정도 보이겠지" 같은 사고로 이어진다.
 */
export const USER_ROLES = ['USER', 'MODERATOR', 'ADMIN'] as const
export type TUserRole = (typeof USER_ROLES)[number]
export const TUserRoleSchema = t.Union(USER_ROLES.map((r) => t.Literal(r)))

export const TPagination = t.Object({
    /** 커서 페이지네이션. offset 은 피드처럼 삽입이 잦은 목록에서 중복·누락을 만든다. */
    cursor: t.Optional(t.String()),
    limit: t.Optional(t.Number({ minimum: 1, maximum: 50, default: 20 })),
})

export interface CursorPage<T> {
    items: T[]
    nextCursor: string | null
}

/**
 * 응답 직렬화 안전 변환.
 *
 * Date → ISO 문자열, BigInt → 문자열. JSON.stringify 는 BigInt 에서 throw 하는데 그 시점이
 * 이미 작업이 성공한 뒤라 500 으로만 보인다. 모든 핸들러가 반환 직전에 이 함수를 통과시킨다.
 */
export function toJsonSafe<T>(value: T): unknown {
    if (typeof value === 'bigint') return value.toString()
    if (value instanceof Date) return value.toISOString()
    if (Array.isArray(value)) return value.map(toJsonSafe)
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonSafe(v)]))
    }
    return value
}

/**
 * 핸들러 응답 변환.
 *
 * 컨트롤러는 이것만 반환한다. `TApiEnvelope` 가 선언한 `{ code, data? }` 와 정확히 같은
 * 형태를 돌려주므로 Elysia 의 응답 스키마 검증과 타입이 어긋나지 않는다. `toJsonSafe` 를
 * 직접 반환하면 `unknown` 이 되어 선언한 응답 스키마와 맞지 않는다.
 */
export function respond<T>(result: ApiResult<T>): { code: number; data?: unknown } {
    return result.data === undefined
        ? { code: result.code }
        : { code: result.code, data: toJsonSafe(result.data) }
}

export function ok<T>(data?: T): ApiResult<T> {
    return data === undefined ? { code: ResponseCodes.SUCCESS } : { code: ResponseCodes.SUCCESS, data }
}

export function fail(code: ResponseCodes): ApiResult<never> {
    return { code }
}
