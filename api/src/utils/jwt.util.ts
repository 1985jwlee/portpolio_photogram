// 토큰 발급/검증.
//
// 두 종류의 토큰이 있고 역할이 엄격히 분리된다. 이 분리가 무너지면 MFA 가 통째로 우회된다.
//
//   mfaToken    수명 5분. "비밀번호는 맞았고 2단계가 남았다" 만 증명한다. 업무 엔드포인트를
//               절대 인가하지 않는다. 클라이언트가 들고 있어도 되는 값이다.
//   authToken   본 세션. 2단계까지 끝난 뒤에만 발급된다. web 은 HttpOnly 쿠키,
//               mobile 은 OS 보안 저장소에 보관한다.
//
// 불변식: 비밀번호를 받는 코드 경로에서 authToken 이 발급되는 일은 없다.

import { SignJWT, jwtVerify, type JWTPayload } from 'jose'
import { env } from '@/configs/configs.ts'
import type { TUserRole } from '@/dto/dto.common.ts'

const ALGORITHM = 'HS512'
const authSecret = new TextEncoder().encode(env.auth.authTokenSecret)
const mfaSecret = new TextEncoder().encode(env.auth.mfaTokenSecret)

/** 토큰 종류 판별자. 서명이 유효해도 kind 가 다르면 거부한다. */
export type TTokenKind = 'auth' | 'mfa'

export interface AuthTokenClaims extends JWTPayload {
    sub: string
    role: TUserRole
    /** 세션 식별자. 개별 세션 폐기와 리프레시 로테이션에 쓴다. */
    jti: string
    kind: 'auth'
}

export interface MfaTokenClaims extends JWTPayload {
    sub: string
    jti: string
    kind: 'mfa'
}

export type VerifyOutcome<T> =
    | { ok: true; claims: T }
    | { ok: false; reason: 'expired' | 'invalid' | 'wrong-kind' }

export async function issueAuthToken(input: { userId: string; role: TUserRole; jti: string }): Promise<string> {
    return new SignJWT({ role: input.role, kind: 'auth' })
        .setProtectedHeader({ alg: ALGORITHM })
        .setSubject(input.userId)
        .setJti(input.jti)
        .setIssuer(env.auth.issuer)
        .setIssuedAt()
        .setExpirationTime(`${env.auth.authTokenTtlSeconds}s`)
        .sign(authSecret)
}

export async function issueMfaToken(input: { userId: string; jti: string }): Promise<string> {
    // 별도 키로 서명한다. kind 클레임 검사가 1차 방어이고, 키 분리는 그 검사가 빠졌을 때의
    // 2차 방어선이다 — mfaToken 을 authToken 자리에 넣어도 서명 자체가 통과하지 못한다.
    return new SignJWT({ kind: 'mfa' })
        .setProtectedHeader({ alg: ALGORITHM })
        .setSubject(input.userId)
        .setJti(input.jti)
        .setIssuer(env.auth.issuer)
        .setIssuedAt()
        .setExpirationTime(`${env.auth.mfaTokenTtlSeconds}s`)
        .sign(mfaSecret)
}

export async function verifyAuthToken(token: string): Promise<VerifyOutcome<AuthTokenClaims>> {
    return verify<AuthTokenClaims>(token, authSecret, 'auth')
}

export async function verifyMfaToken(token: string): Promise<VerifyOutcome<MfaTokenClaims>> {
    return verify<MfaTokenClaims>(token, mfaSecret, 'mfa')
}

async function verify<T extends JWTPayload & { kind: TTokenKind }>(
    token: string,
    secret: Uint8Array,
    expectedKind: TTokenKind,
): Promise<VerifyOutcome<T>> {
    try {
        const { payload } = await jwtVerify(token, secret, {
            issuer: env.auth.issuer,
            // 알고리즘을 고정한다. 생략하면 라이브러리가 헤더의 alg 를 신뢰하게 되고,
            // 그것이 alg=none / HS-vs-RS 혼동 공격의 입구다.
            algorithms: [ALGORITHM],
        })
        if ((payload as { kind?: string }).kind !== expectedKind) return { ok: false, reason: 'wrong-kind' }
        if (typeof payload.jti !== 'string' || typeof payload.sub !== 'string') return { ok: false, reason: 'invalid' }
        return { ok: true, claims: payload as T }
    } catch (error) {
        const expired = error instanceof Error && error.name === 'JWTExpired'
        return { ok: false, reason: expired ? 'expired' : 'invalid' }
    }
}

// ------------------------------------------------------------------ 쿠키

export const AUTH_COOKIE = 'pg_auth'
export const REFRESH_COOKIE = 'pg_refresh'

/**
 * 쿠키 옵션.
 *
 * sameSite=lax 는 CSRF 를 대부분 막으면서 외부 링크 진입(딥링크·공유 URL)을 유지한다.
 * strict 로 두면 공유된 게시물 링크를 눌러 들어온 사용자가 매번 로그아웃 상태로 보인다.
 */
export function authCookieOptions(maxAgeSeconds = env.auth.authTokenTtlSeconds) {
    return {
        httpOnly: true,
        secure: env.isProduction,
        sameSite: 'lax' as const,
        path: '/',
        maxAge: maxAgeSeconds,
        ...(env.auth.cookieDomain ? { domain: env.auth.cookieDomain } : {}),
    }
}

/** 리프레시 쿠키는 갱신 엔드포인트에만 전송되도록 path 를 좁힌다. */
export function refreshCookieOptions(maxAgeSeconds: number) {
    return { ...authCookieOptions(maxAgeSeconds), path: '/api/auth' }
}
