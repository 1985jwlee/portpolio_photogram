// 인증/인가 가드.
//
// 가드는 스스로 요청을 끊지 않는다. `store.authority` 에 판정 결과만 실어주고, 핸들러가
// 첫 줄에서 확인해 조기 반환한다. 실패 경로가 미들웨어에 숨지 않고 핸들러에 보이므로
// "이 라우트가 실제로 보호되고 있나" 를 핸들러만 읽고 답할 수 있다.
//
// 토큰 출처는 두 가지다:
//   - 쿠키(pg_auth)  — web. HttpOnly 라 페이지 스크립트가 읽지 못한다.
//   - Bearer 헤더    — mobile. RN 에는 HttpOnly 개념이 없어 OS 보안 저장소 + 헤더를 쓴다.
// 서버는 두 경로를 같은 검증에 태운다. 클라이언트만 다르고 인가 로직은 하나다.

import { singleton } from 'tsyringe'
import { Elysia } from 'elysia'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import type { TUserRole } from '@/dto/dto.common.ts'
import { verifyAuthToken, AUTH_COOKIE } from '@/utils/jwt.util.ts'

export interface AuthGuardResponse {
    authcode: ResponseCodes
    userId?: string
    role?: TUserRole
    /** 세션 식별자. 감사 로그와 개별 세션 폐기에 쓴다. */
    jti?: string
}

export interface GuardOptions {
    /** 허용 역할. 생략하면 인증된 사용자 전부. */
    roles?: readonly TUserRole[]
    /**
     * 비인증 접근을 허용하되 신원이 있으면 채워준다.
     *
     * 공개 프로필처럼 "로그인 여부에 따라 보이는 내용이 달라지는" 라우트용이다. 이런 라우트를
     * 보호 라우트로 만들면 비로그인 사용자가 공개 게시물조차 못 보고, 완전 공개로 두면
     * 팔로우 여부에 따른 분기를 할 수 없다.
     */
    optional?: boolean
}

@singleton()
export class AuthGuard {
    authguard(options: GuardOptions = {}) {
        const name = `authguard:${options.roles?.join(',') ?? 'any'}:${options.optional ? 'opt' : 'req'}`
        return new Elysia({ name })
            .derive({ as: 'scoped' }, async ({ headers, cookie }) => ({
                authority: await resolveAuthority(
                    cookie[AUTH_COOKIE]?.value as string | undefined,
                    headers.authorization,
                    options,
                ),
            }))
    }
}

async function resolveAuthority(
    cookieToken: string | undefined,
    authorizationHeader: string | undefined,
    options: GuardOptions,
): Promise<AuthGuardResponse> {
    const token = cookieToken ?? extractBearer(authorizationHeader)

    if (!token) {
        return { authcode: options.optional ? ResponseCodes.SUCCESS : ResponseCodes.JWT_ERROR }
    }

    const result = await verifyAuthToken(token)
    if (!result.ok) {
        // optional 라우트라도 "만료된 토큰" 은 그대로 알려준다. 조용히 익명 취급하면
        // 클라이언트가 재로그인 시점을 놓치고 계속 비로그인 화면을 보게 된다.
        return { authcode: result.reason === 'expired' ? ResponseCodes.JWT_EXPIRED : ResponseCodes.JWT_ERROR }
    }

    const { sub, role, jti } = result.claims
    if (options.roles && !options.roles.includes(role)) {
        return { authcode: ResponseCodes.FORBIDDEN, userId: sub, role, jti }
    }
    return { authcode: ResponseCodes.SUCCESS, userId: sub, role, jti }
}

function extractBearer(header: string | undefined): string | undefined {
    if (!header?.startsWith('Bearer ')) return undefined
    return header.slice(7).trim() || undefined
}
