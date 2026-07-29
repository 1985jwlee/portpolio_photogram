// 계정 수명주기 — 가입, 비밀번호 변경, 프로필 갱신.
//
// AuthService(로그인·세션)와 분리되어 있다. 두 관심사를 한 클래스에 두면 비밀번호를 검증하는
// 코드와 세션을 발급하는 코드가 인접하게 되고, 리팩터링 과정에서 1단계에 authToken 발급이
// 끼어드는 사고가 난다. DI 는 registerSingleton + useToken alias 로 각각의 인터페이스에 건다.

import { singleton, inject } from 'tsyringe'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import { UserRepository } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { consoleLog } from '@/coremodules/helper.coremodule.ts'

export interface SignUpInput {
    username: string
    email: string
    password: string
    displayName: string
}

export interface PublicProfile {
    id: string
    username: string
    displayName: string
    bio: string | null
    avatarUrl: string | null
    isPrivate: boolean
    followerCount: number
    followingCount: number
    postCount: number
}

export interface IAccountService {
    signUp(input: SignUpInput): Promise<ApiResult<{ userId: string }>>
    changePassword(userId: string, currentPassword: string, newPassword: string): Promise<ApiResult<never>>
    updateProfile(userId: string, patch: { displayName?: string; bio?: string; isPrivate?: boolean; avatarUrl?: string }): Promise<ApiResult<PublicProfile>>
}

// 사용자명 규칙. 예약어와 형식 위반을 가입 시점에 막는다.
const USERNAME_PATTERN = /^[a-z0-9._]{3,30}$/
const RESERVED_USERNAMES = new Set(['admin', 'root', 'api', 'support', 'photogram', 'about', 'explore', 'settings'])

@singleton()
export class AccountService implements IAccountService {
    constructor(
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(IdGenerator) private readonly idgen: IdGenerator,
    ) {}

    async signUp(input: SignUpInput): Promise<ApiResult<{ userId: string }>> {
        const username = input.username.trim().toLowerCase()
        const email = input.email.trim().toLowerCase()

        if (!USERNAME_PATTERN.test(username) || RESERVED_USERNAMES.has(username)) {
            return { code: ResponseCodes.INVALID_REQUEST_DATA }
        }

        // Argon2id. bcrypt 와 달리 메모리 비용이 있어 GPU 병렬 크래킹에 훨씬 비싸다.
        const passwordHash = await Bun.password.hash(input.password, {
            algorithm: 'argon2id',
            memoryCost: 19456,
            timeCost: 2,
        })

        const created = await this.users.create({
            id: this.idgen.next(),
            username,
            email,
            passwordHash,
            displayName: input.displayName.trim() || username,
        })

        // 유일 인덱스 위반이 곧 "이미 존재함" 이다. 사전 SELECT 로 검사하면 두 요청이
        // 동시에 통과하는 창이 남는다.
        if (created.code === DBResultCodes.DUPLICATE) {
            if (created.conflict === 'email') return { code: ResponseCodes.DUPLICATE_EMAIL }
            if (created.conflict === 'username') return { code: ResponseCodes.DUPLICATE_USERNAME }
            return { code: ResponseCodes.DUPLICATE_KEY }
        }
        if (created.code !== DBResultCodes.SUCCESS || !created.data) return { code: ResponseCodes.DATABASE_EXCEPTION }

        consoleLog('가입 완료', { userId: created.data.id, username })
        return { code: ResponseCodes.SUCCESS, data: { userId: created.data.id } }
    }

    /**
     * 비밀번호 변경.
     *
     * 현재 비밀번호를 다시 요구하고, 성공 시 전 세션을 폐기한다. 폐기하지 않으면 비밀번호를
     * 바꾼 이유(세션 탈취 의심)가 해소되지 않는다 — 공격자의 세션이 그대로 살아 있다.
     */
    async changePassword(userId: string, currentPassword: string, newPassword: string): Promise<ApiResult<never>> {
        const found = await this.users.readById(userId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        const ok = await Bun.password.verify(currentPassword, found.data.passwordHash).catch(() => false)
        if (!ok) return { code: ResponseCodes.FORBIDDEN }

        const passwordHash = await Bun.password.hash(newPassword, {
            algorithm: 'argon2id', memoryCost: 19456, timeCost: 2,
        })
        const updated = await this.users.updateById(userId, { passwordHash })
        if (updated.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }

        await this.cache.revokeAllSessions(userId)
        consoleLog('비밀번호 변경 및 전 세션 폐기', { userId })
        return { code: ResponseCodes.SUCCESS }
    }

    async updateProfile(
        userId: string,
        patch: { displayName?: string; bio?: string; isPrivate?: boolean; avatarUrl?: string },
    ): Promise<ApiResult<PublicProfile>> {
        const updated = await this.users.updateById(userId, patch)
        if (updated.code !== DBResultCodes.SUCCESS || !updated.data) return { code: ResponseCodes.DATABASE_EXCEPTION }
        return { code: ResponseCodes.SUCCESS, data: toPublicProfile(updated.data) }
    }
}

/**
 * 공개 프로필 투영.
 *
 * passwordHash·email·mfaSecret 을 제외하는 것이 아니라, 내보낼 필드를 나열한다. 제외 목록
 * 방식은 새 컬럼이 추가될 때 기본값이 "노출" 이 되어 언젠가 민감 필드가 새어 나간다.
 */
export function toPublicProfile(row: {
    id: string; username: string; displayName: string; bio: string | null
    avatarUrl: string | null; isPrivate: boolean
    followerCount: number; followingCount: number; postCount: number
}): PublicProfile {
    return {
        id: row.id,
        username: row.username,
        displayName: row.displayName,
        bio: row.bio,
        avatarUrl: row.avatarUrl,
        isPrivate: row.isPrivate,
        followerCount: row.followerCount,
        followingCount: row.followingCount,
        postCount: row.postCount,
    }
}
