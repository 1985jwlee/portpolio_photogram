// 2단계 인증 (TOTP).
//
// 등록과 검증을 한 서비스에 두되, 검증은 로그인 흐름(AuthService)에서만 호출된다.
// 시도 제한이 여기 있는 이유: TOTP 는 6자리라 무제한 시도를 허용하면 사실상 뚫린다.

import { singleton, inject } from 'tsyringe'
import { TOTP, Secret } from 'otpauth'
import { env } from '@/configs/configs.ts'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import { UserRepository } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { consoleLogWarning } from '@/coremodules/helper.coremodule.ts'

/** 실패 사유. 호출부가 코드만으로는 구분할 수 없는 정보를 함께 돌려준다. */
export type MFATOTPFailureReason = 'NOT_REGISTERED' | 'INVALID_CODE' | 'TOO_MANY_ATTEMPTS' | 'CHALLENGE_EXPIRED'

export interface MfaVerifyResult {
    code: ResponseCodes
    reason?: MFATOTPFailureReason
}

export interface IMFAService {
    beginEnrollment(userId: string): Promise<ApiResult<{ secret: string; otpauthUrl: string }>>
    confirmEnrollment(userId: string, otp: string): Promise<MfaVerifyResult>
    verify(userId: string, otp: string): Promise<MfaVerifyResult>
    disable(userId: string, otp: string): Promise<MfaVerifyResult>
}

@singleton()
export class MFAService implements IMFAService {
    constructor(
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
    ) {}

    /**
     * 등록 시작 — 시크릿을 만들어 저장하되 mfaRegistered 는 아직 false 로 둔다.
     *
     * 이 분리가 없으면 QR 을 띄운 순간 MFA 가 켜진 것으로 취급되어, 사용자가 인증 앱에
     * 등록을 마치지 못한 채 계정에서 잠긴다.
     */
    async beginEnrollment(userId: string): Promise<ApiResult<{ secret: string; otpauthUrl: string }>> {
        const found = await this.users.readById(userId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        const secret = new Secret({ size: 20 })
        const totp = this.buildTotp(found.data.email, secret)

        const updated = await this.users.updateById(userId, { mfaSecret: secret.base32, mfaRegistered: false })
        if (updated.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }

        return { code: ResponseCodes.SUCCESS, data: { secret: secret.base32, otpauthUrl: totp.toString() } }
    }

    /** 등록 확정 — 현재 코드를 한 번 맞춰야 mfaRegistered 가 true 가 된다. */
    async confirmEnrollment(userId: string, otp: string): Promise<MfaVerifyResult> {
        const result = await this.verify(userId, otp)
        if (result.code !== ResponseCodes.SUCCESS) return result

        const updated = await this.users.updateById(userId, { mfaRegistered: true })
        if (updated.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }
        return { code: ResponseCodes.SUCCESS }
    }

    async verify(userId: string, otp: string): Promise<MfaVerifyResult> {
        const attempts = await this.cache.readMfaAttempts(userId)
        if (attempts >= env.auth.mfaMaxAttempts) {
            consoleLogWarning('MFA 시도 한도 초과', { userId })
            return { code: ResponseCodes.MFA_LOCKED, reason: 'TOO_MANY_ATTEMPTS' }
        }

        const found = await this.users.readById(userId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data?.mfaSecret) {
            return { code: ResponseCodes.MFA_INVALID, reason: 'NOT_REGISTERED' }
        }

        const totp = this.buildTotp(found.data.email, Secret.fromBase32(found.data.mfaSecret))
        // window:1 — 앞뒤 한 스텝(각 30초)까지 허용해 시계 오차를 흡수한다. 더 넓히면
        // 코드 하나의 재사용 가능 구간이 그만큼 길어진다.
        const delta = totp.validate({ token: otp, window: 1 })

        if (delta === null) {
            await this.cache.incrMfaAttempts(userId)
            return { code: ResponseCodes.MFA_INVALID, reason: 'INVALID_CODE' }
        }

        await this.cache.clearMfaAttempts(userId)
        return { code: ResponseCodes.SUCCESS }
    }

    /**
     * MFA 해제 — 현재 TOTP 재인증을 요구한다.
     *
     * 세션만으로 해제를 허용하면, 탈취된 세션 하나로 2단계를 통째로 걷어낼 수 있다.
     * 2단계의 존재 이유가 "세션 탈취 이후" 이므로 해제도 2단계를 통과해야 한다.
     */
    async disable(userId: string, otp: string): Promise<MfaVerifyResult> {
        const result = await this.verify(userId, otp)
        if (result.code !== ResponseCodes.SUCCESS) return result

        const updated = await this.users.updateById(userId, { mfaSecret: null, mfaRegistered: false })
        if (updated.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }
        return { code: ResponseCodes.SUCCESS }
    }

    private buildTotp(label: string, secret: Secret): TOTP {
        return new TOTP({ issuer: env.auth.issuer, label, algorithm: 'SHA1', digits: 6, period: 30, secret })
    }
}
