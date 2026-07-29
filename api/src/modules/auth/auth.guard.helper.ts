// 핸들러에서 쓰는 인가 판정 헬퍼.
//
// 조기 반환 판정을 핸들러마다 손으로 쓰면 언젠가 한 곳이 빠진다. 빠져도 에러가 나지 않고
// 그냥 인가되므로 발견이 늦다 — 그래서 판정 자체를 함수로 고정한다.

import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import type { AuthGuardResponse } from '@/coremodules/authguard.coremodule.ts'

/** 인증 실패면 해당 코드를, 통과면 null 을 돌려준다. */
export function checkAuthorized(authority: AuthGuardResponse): ResponseCodes | null {
    return authority.authcode === ResponseCodes.SUCCESS ? null : authority.authcode
}

/** optional 가드 라우트에서 신원 유무만 볼 때 사용. */
export function currentUserId(authority: AuthGuardResponse): string | null {
    return authority.authcode === ResponseCodes.SUCCESS ? (authority.userId ?? null) : null
}

/**
 * "본인 또는 운영자" 판정.
 *
 * 사용자 id 로 파라미터화된 라우트에 이 검사가 없으면, 인증만 된 아무나가 다른 사용자를
 * 대상으로 호출할 수 있다.
 */
export function checkSelf(authority: AuthGuardResponse, targetUserId: string): ResponseCodes | null {
    const denied = checkAuthorized(authority)
    if (denied) return denied
    if (authority.userId === targetUserId) return null
    if (authority.role === 'ADMIN' || authority.role === 'MODERATOR') return null
    return ResponseCodes.FORBIDDEN
}

/**
 * 리소스 소유권 판정.
 *
 * 삭제·수정처럼 소유자만 할 수 있는 동작에 쓴다. 다만 가능하면 이 판정을 UPDATE/DELETE 의
 * WHERE 절에 함께 넣는 편이 낫다 — 조회 후 비교는 그 사이에 소유자가 바뀌는 경합을 남긴다.
 * 이 헬퍼는 질의에 녹일 수 없는 경우의 보완재다.
 */
export function checkResourceOwner(authority: AuthGuardResponse, ownerId: string): ResponseCodes | null {
    const denied = checkAuthorized(authority)
    if (denied) return denied
    if (authority.userId === ownerId) return null
    // 운영자도 남의 게시물을 수정하지는 못한다. 신고 처리는 ops-console 의 별도 경로이며,
    // 서비스 API 에 운영 권한을 겹쳐 두면 두 권한 축이 섞인다.
    return ResponseCodes.FORBIDDEN
}
