// 인증 라우트.
//
// 인증불요 그룹과 인증필요 그룹을 두 개의 Elysia 인스턴스로 분리한다. "어떤 라우트가
// 공개인가" 를 그룹만 보고 답할 수 있어야 하고, 핸들러마다 가드 유무를 확인하는 방식은
// 언젠가 한 곳이 빠진다.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized } from './auth.guard.helper.ts'
import { AuthService } from './auth.service.ts'
import { AccountService } from './account.service.ts'
import { MFAService } from './mfa.service.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { respond } from '@/dto/dto.common.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import { TApiEnvelope } from '@/dto/dto.common.ts'
import {
    TSignUpRequest, TSignInRequest, TMfaVerifyRequest, TChangePasswordRequest,
} from '@/configs/pgschema/typebox.ts'
import {
    AUTH_COOKIE, REFRESH_COOKIE, authCookieOptions, refreshCookieOptions,
} from '@/utils/jwt.util.ts'
import { env } from '@/configs/configs.ts'
import type { SignInResult } from './auth.service.ts'

/** Elysia 가 넘겨주는 쿠키 컨테이너. 값 타입은 런타임에 결정되므로 좁히지 않는다. */
type CookieJar = Record<string, { set: (value: Record<string, unknown>) => void } | undefined>

@singleton()
export class AuthController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(AuthService) private readonly auth: AuthService,
        @inject(AccountService) private readonly account: AccountService,
        @inject(MFAService) private readonly mfa: MFAService,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
    ) { super() }

    routes() {
        return new Elysia().use(this.publicRoutes()).use(this.protectedRoutes())
    }

    // ------------------------------------------------------------ 인증불요

    private publicRoutes() {
        return new Elysia({ prefix: '/api/auth' }).use(this.instrument())
            .post('/signup', async ({ body, server, request }) => {
                // 가입은 IP 기준 레이트리밋. 계정 대량 생성을 막는 최소 방어다.
                const ip = clientIp(request, server)
                const limit = await this.cache.rateLimit('signup', ip, 5, 3600)
                if (!limit.allowed) return respond({ code: ResponseCodes.RATE_LIMITED })

                return respond(await this.account.signUp(body))
            }, { body: TSignUpRequest, response: TApiEnvelope, detail: { summary: '회원가입', tags: ['auth'] } })

            .post('/signin', async ({ body, cookie, server, request }) => {
                // 로그인은 계정(identity) 기준으로도 제한한다. IP 만 보면 분산된 크리덴셜
                // 스터핑이 그대로 통과한다.
                const ip = clientIp(request, server)
                const [byIp, byIdentity] = await Promise.all([
                    this.cache.rateLimit('signin:ip', ip, 30, 600),
                    this.cache.rateLimit('signin:id', body.identity.toLowerCase(), 10, 600),
                ])
                if (!byIp.allowed || !byIdentity.allowed) {
                    return respond({ code: ResponseCodes.RATE_LIMITED })
                }

                const result = await this.auth.signIn(body.identity, body.password)
                if (result.code !== ResponseCodes.SUCCESS || !result.data) return respond({ code: result.code })
                return respond(this.emitSession(result.data, cookie))
            }, { body: TSignInRequest, response: TApiEnvelope, detail: { summary: '로그인 1단계', tags: ['auth'] } })

            .post('/mfa/verify', async ({ body, cookie }) => {
                const result = await this.auth.completeMfa(body.mfaToken, body.otp)
                if (result.code !== ResponseCodes.SUCCESS || !result.data) return respond({ code: result.code })
                return respond(this.emitSession(result.data, cookie))
            }, { body: TMfaVerifyRequest, response: TApiEnvelope, detail: { summary: '로그인 2단계 (TOTP)', tags: ['auth'] } })

            .post('/refresh', async ({ cookie, body }) => {
                // 모바일은 쿠키를 쓰지 않으므로 본문으로도 받는다. 웹은 path 가 좁혀진
                // HttpOnly 쿠키로 자동 전송된다.
                const refreshJti = (cookie[REFRESH_COOKIE]?.value as string | undefined) ?? body.refreshToken
                if (!refreshJti) return respond({ code: ResponseCodes.JWT_ERROR })

                const result = await this.auth.refresh(refreshJti)
                if (result.code !== ResponseCodes.SUCCESS || !result.data) return respond({ code: result.code })
                return respond(this.emitSession(result.data, cookie))
            }, {
                body: t.Object({ refreshToken: t.Optional(t.String()) }),
                response: TApiEnvelope,
                detail: { summary: '세션 갱신 (로테이션)', tags: ['auth'] },
            })
    }

    // ------------------------------------------------------------ 인증필요

    private protectedRoutes() {
        return new Elysia({ prefix: '/api/auth' }).use(this.instrument())
            .use(this.guard.authguard())

            .get('/session', async ({ authority }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.auth.currentSession(authority.userId!))
            }, {
                response: TApiEnvelope,
                detail: {
                    summary: '현재 세션 조회',
                    description: '모바일 부팅 시 세션 복원에 쓴다. 토큰 클레임이 아니라 DB 를 읽으므로 정지·역할 변경이 즉시 반영된다.',
                    tags: ['auth'],
                },
            })

            .post('/signout', async ({ authority, cookie }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })

                await this.auth.signOut(authority.userId!, authority.jti!)
                this.clearSessionCookies(cookie)
                return respond({ code: ResponseCodes.SUCCESS })
            }, { response: TApiEnvelope, detail: { summary: '로그아웃', tags: ['auth'] } })

            .post('/password', async ({ authority, body, cookie }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })

                const result = await this.account.changePassword(authority.userId!, body.currentPassword, body.newPassword)
                // 전 세션이 폐기됐으므로 현재 쿠키도 정리한다. 남겨두면 클라이언트가
                // 죽은 토큰으로 계속 시도하다 혼란스러운 401 을 본다.
                if (result.code === ResponseCodes.SUCCESS) this.clearSessionCookies(cookie)
                return respond(result)
            }, { body: TChangePasswordRequest, response: TApiEnvelope, detail: { summary: '비밀번호 변경', tags: ['auth'] } })

            .post('/mfa/enroll', async ({ authority }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.mfa.beginEnrollment(authority.userId!))
            }, { response: TApiEnvelope, detail: { summary: 'MFA 등록 시작', tags: ['auth'] } })

            .post('/mfa/enroll/confirm', async ({ authority, body }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.mfa.confirmEnrollment(authority.userId!, body.otp))
            }, {
                body: t.Object({ otp: t.String({ minLength: 6, maxLength: 8 }) }),
                response: TApiEnvelope,
                detail: { summary: 'MFA 등록 확정', tags: ['auth'] },
            })

            .delete('/mfa', async ({ authority, body }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                // 해제도 현재 TOTP 를 요구한다 — 세션만으로 해제되면 2단계의 존재 이유가 사라진다.
                return respond(await this.mfa.disable(authority.userId!, body.otp))
            }, {
                body: t.Object({ otp: t.String({ minLength: 6, maxLength: 8 }) }),
                response: TApiEnvelope,
                detail: { summary: 'MFA 해제', tags: ['auth'] },
            })
    }

    // ------------------------------------------------------------- 내부

    /**
     * 세션을 클라이언트로 내보낸다.
     *
     * 웹: HttpOnly 쿠키. 응답 본문에 토큰을 넣지 않는다 — 본문의 토큰은 곧 페이지
     *     스크립트가 읽을 수 있는 토큰이고, XSS 한 번이면 그대로 유출된다.
     * 모바일: 쿠키 저장소가 없으므로 본문으로도 내려준다. 클라이언트가 OS 보안
     *     저장소(Keychain/Keystore)에 넣고 Authorization 헤더로 보낸다.
     */
    private emitSession(result: SignInResult, cookie: CookieJar): ApiResult<Record<string, unknown>> {
        if (result.mfaRequired) {
            return { code: ResponseCodes.SUCCESS, data: { mfaRequired: true, mfaToken: result.mfaToken } }
        }

        if (result.authToken) {
            cookie[AUTH_COOKIE]?.set({ value: result.authToken, ...authCookieOptions() })
        }
        if (result.refreshToken) {
            cookie[REFRESH_COOKIE]?.set({
                value: result.refreshToken,
                ...refreshCookieOptions(env.auth.authTokenTtlSeconds * 4),
            })
        }

        return {
            code: ResponseCodes.SUCCESS,
            data: {
                mfaRequired: false,
                userId: result.userId,
                role: result.role,
                // 모바일 전용. 웹 클라이언트는 이 값을 읽지 않고 쿠키에 의존한다.
                authToken: result.authToken,
                refreshToken: result.refreshToken,
                expiresIn: env.auth.authTokenTtlSeconds,
            },
        }
    }

    private clearSessionCookies(cookie: CookieJar): void {
        cookie[AUTH_COOKIE]?.set({ value: '', ...authCookieOptions(0) })
        cookie[REFRESH_COOKIE]?.set({ value: '', ...refreshCookieOptions(0) })
    }
}

/**
 * 클라이언트 IP.
 *
 * nginx 가 앞에 있으므로 X-Forwarded-For 의 *첫* 값을 쓴다. 마지막 값을 쓰면 프록시 IP 가
 * 잡혀 전 사용자가 한 버킷을 공유하게 되고, 헤더를 통째로 신뢰하면 클라이언트가 임의 IP 를
 * 넣어 레이트리밋을 우회한다 — nginx 가 이 헤더를 덮어쓰는 설정이 전제다.
 */
function clientIp(request: Request, server: { requestIP?: (req: Request) => { address: string } | null } | null): string {
    const forwarded = request.headers.get('x-forwarded-for')
    if (forwarded) {
        const first = forwarded.split(',')[0]?.trim()
        if (first) return first
    }
    return server?.requestIP?.(request)?.address ?? 'unknown'
}
