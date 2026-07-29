// 로그인·세션.
//
// 계정 수명주기(가입·비밀번호 변경 등)는 AccountService 가 갖는다. 둘을 한 클래스에 두면
// "비밀번호를 검증하는 코드" 와 "세션을 발급하는 코드" 가 같은 파일에 붙어 있게 되고,
// 그 상태에서 리팩터링을 하다 보면 1단계에서 authToken 을 발급하는 경로가 생긴다.

import { singleton, inject } from 'tsyringe'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult, TUserRole } from '@/dto/dto.common.ts'
import { UserRepository } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { MFAService } from './mfa.service.ts'
import { issueAuthToken, issueMfaToken, verifyMfaToken } from '@/utils/jwt.util.ts'
import { newSessionId } from '@/coremodules/idgenerator.coremodule.ts'
import { env } from '@/configs/configs.ts'
import { consoleLog } from '@/coremodules/helper.coremodule.ts'

export interface SignInResult {
    mfaRequired: boolean
    /** 2단계가 남았을 때만 채워진다. 업무 엔드포인트를 인가하지 않는다. */
    mfaToken?: string
    /** 2단계가 없거나 끝났을 때만 채워진다. 컨트롤러가 쿠키/헤더로 내보낸다. */
    authToken?: string
    refreshToken?: string
    role?: TUserRole
    userId?: string
}

/** 현재 세션 요약. 토큰에 없는 정보(사용자명)를 담아 클라이언트가 별도 조회를 안 하게 한다. */
export interface CurrentSession {
    userId: string
    role: TUserRole
    username: string
    displayName: string
    avatarUrl: string | null
}

export interface IAuthService {
    signIn(identity: string, password: string): Promise<ApiResult<SignInResult>>
    currentSession(userId: string): Promise<ApiResult<CurrentSession>>
    completeMfa(mfaToken: string, otp: string): Promise<ApiResult<SignInResult>>
    refresh(refreshJti: string): Promise<ApiResult<SignInResult>>
    signOut(userId: string, jti: string): Promise<ApiResult<never>>
    signOutAll(userId: string): Promise<ApiResult<never>>
}

// 존재하지 않는 계정에서도 해시 검증과 비슷한 시간을 쓰기 위한 고정 해시.
const DUMMY_HASH = '$argon2id$v=19$m=65536,t=2,p=1$Zm9vYmFyYmF6cXV4c2FsdA$8Yq0hLcQ0aXwqf9m6TZ1kQ2Fh7vJ8sN3pR5tU7wY9aM'

@singleton()
export class AuthService implements IAuthService {
    constructor(
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(MFAService) private readonly mfa: MFAService,
    ) {}

    async signIn(identity: string, password: string): Promise<ApiResult<SignInResult>> {
        const found = await this.users.readByIdentity(identity)

        // 계정 부재와 비밀번호 불일치를 같은 응답으로 돌려준다. 구분하면 로그인 엔드포인트가
        // 계정 존재 여부를 알려주는 조회 도구가 된다.
        if (found.code !== DBResultCodes.SUCCESS || !found.data) {
            await Bun.password.verify(password, DUMMY_HASH).catch(() => false)
            return { code: ResponseCodes.JWT_ERROR }
        }

        const user = found.data
        const passwordOk = await Bun.password.verify(password, user.passwordHash).catch(() => false)
        if (!passwordOk) return { code: ResponseCodes.JWT_ERROR }

        // 비밀번호 검증 **후**에 상태를 본다. 먼저 검사하면 정지 계정인지가 비밀번호를
        // 모르는 사람에게도 드러나 계정 열거 수단이 된다.
        if (user.status !== 'ACTIVE') {
            consoleLog('비활성 계정 로그인 시도', { userId: user.id, status: user.status })
            return { code: ResponseCodes.FORBIDDEN }
        }

        if (user.mfaRegistered) {
            // 여기서 authToken 을 만들지 않는다. mfaToken 은 "비밀번호는 맞았다" 만 증명한다.
            const jti = newSessionId()
            const mfaToken = await issueMfaToken({ userId: user.id, jti })
            await this.cache.setMfaChallenge(jti, user.id)
            return { code: ResponseCodes.SUCCESS, data: { mfaRequired: true, mfaToken } }
        }

        return { code: ResponseCodes.SUCCESS, data: await this.establishSession(user.id, user.role) }
    }

    /** 2단계 완료. MFA 사용자에게 authToken 이 발급되는 유일한 경로다. */
    async completeMfa(mfaToken: string, otp: string): Promise<ApiResult<SignInResult>> {
        const verified = await verifyMfaToken(mfaToken)
        if (!verified.ok) {
            return { code: verified.reason === 'expired' ? ResponseCodes.JWT_EXPIRED : ResponseCodes.MFA_INVALID }
        }

        // 챌린지가 캐시에 남아 있어야 한다. 이 확인이 없으면 탈취된 mfaToken 이 만료 전까지
        // 몇 번이고 재사용된다 — 서명 검증만으로는 "이미 쓴 토큰" 을 걸러내지 못한다.
        const challengeOwner = await this.cache.readMfaChallenge(verified.claims.jti)
        if (!challengeOwner || challengeOwner !== verified.claims.sub) {
            return { code: ResponseCodes.MFA_INVALID }
        }

        const result = await this.mfa.verify(verified.claims.sub, otp)
        if (result.code !== ResponseCodes.SUCCESS) return { code: result.code }

        // 1회용이므로 성공 즉시 소각한다.
        await this.cache.clearMfaChallenge(verified.claims.jti)

        const found = await this.users.readById(verified.claims.sub)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        return { code: ResponseCodes.SUCCESS, data: await this.establishSession(found.data.id, found.data.role) }
    }

    /**
     * 리프레시 로테이션.
     *
     * 사용된 리프레시 토큰은 즉시 소각되고 새 토큰이 발급된다. 재사용을 허용하면 탈취된
     * 토큰이 만료까지 계속 유효하다 — 특히 세션이 긴 모바일에서 위험이 크다.
     */
    async refresh(refreshJti: string): Promise<ApiResult<SignInResult>> {
        const userId = await this.cache.consumeRefreshToken(refreshJti)
        if (!userId) return { code: ResponseCodes.JWT_ERROR }

        const found = await this.users.readById(userId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.JWT_ERROR }

        return { code: ResponseCodes.SUCCESS, data: await this.establishSession(found.data.id, found.data.role) }
    }

    /**
     * 현재 세션 조회.
     *
     * 모바일이 부팅 시 보안 저장소의 토큰으로 이것을 불러 세션을 복원한다. 웹은 쿠키가
     * 자동으로 실려 오지만, 화면에 쓸 사용자명·아바타는 토큰 클레임에 없으므로 양쪽 다
     * 이 엔드포인트가 필요하다.
     *
     * 토큰 클레임을 그대로 믿지 않고 DB 를 다시 읽는다 — 토큰 발급 후 계정이 정지되거나
     * 역할이 바뀌었을 수 있고, 그 변경이 토큰 만료까지 반영되지 않으면 안 된다.
     */
    async currentSession(userId: string): Promise<ApiResult<CurrentSession>> {
        const found = await this.users.readById(userId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) {
            // 토큰은 유효한데 사용자가 없다 = 탈퇴했거나 삭제됐다. 인증 실패로 돌려주면
            // 클라이언트가 세션을 정리하고 로그인 화면으로 간다.
            return { code: ResponseCodes.JWT_ERROR }
        }
        if (found.data.status !== 'ACTIVE') {
            return { code: ResponseCodes.FORBIDDEN }
        }

        return {
            code: ResponseCodes.SUCCESS,
            data: {
                userId: found.data.id,
                role: found.data.role,
                username: found.data.username,
                displayName: found.data.displayName,
                avatarUrl: found.data.avatarUrl,
            },
        }
    }

    async signOut(userId: string, jti: string): Promise<ApiResult<never>> {
        await this.cache.consumeRefreshToken(jti)
        consoleLog('로그아웃', { userId })
        return { code: ResponseCodes.SUCCESS }
    }

    /** 비밀번호 변경 후 등 전 세션 폐기. */
    async signOutAll(userId: string): Promise<ApiResult<never>> {
        await this.cache.revokeAllSessions(userId)
        return { code: ResponseCodes.SUCCESS }
    }

    private async establishSession(userId: string, role: TUserRole): Promise<SignInResult> {
        const jti = newSessionId()
        const authToken = await issueAuthToken({ userId, role, jti })

        // 리프레시 토큰은 JWT 가 아니라 불투명 식별자다. Redis 에 있어야만 유효하므로
        // 서버가 즉시 폐기할 수 있다 — 자체 검증되는 JWT 는 만료 전 회수가 불가능하다.
        const refreshJti = newSessionId()
        await this.cache.setRefreshToken(refreshJti, userId)

        await this.users.touchLastLogin(userId)
        consoleLog('세션 발급', { userId, role })

        return {
            mfaRequired: false,
            authToken,
            refreshToken: refreshJti,
            role,
            userId,
        }
    }
}

export const AUTH_TOKEN_TTL = env.auth.authTokenTtlSeconds
