// HTTP 클라이언트 (모바일).
//
// 웹과 두 가지가 다르다:
//   1. 토큰을 `Authorization: Bearer` 로 직접 실어 보낸다. 쿠키 저장소가 없다.
//   2. 401 시 **자동 갱신 후 1회 재시도**한다. 모바일 세션은 길고 앱이 백그라운드에
//      오래 머물다 돌아오므로, 만료된 토큰으로 복귀하는 것이 정상 경로다.
//
// 서버 쪽은 분기하지 않는다 — authguard 가 쿠키 우선, 없으면 Bearer 를 읽는다.

import { ResponseCodes, isAuthFailure, type ApiResponse } from '@photogram/client-core'
import { clearSession, readAccessToken, readRefreshToken, saveSession } from './tokenStore'

const API_BASE = process.env.EXPO_PUBLIC_API_BASE ?? 'http://localhost:4000'
const DEFAULT_TIMEOUT_MS = 15_000

let onSessionLost: (() => void) | null = null

export function setSessionLostHandler(handler: () => void): void {
    onSessionLost = handler
}

/**
 * 갱신 중복 방지.
 *
 * 화면 여러 개가 동시에 복귀하면 401 이 한꺼번에 터진다. 각자 갱신하면 리프레시 토큰이
 * 로테이션되므로 첫 번째만 성공하고 나머지는 전부 로그아웃된다. 진행 중인 갱신을 공유해
 * 한 번만 돌게 한다.
 */
let refreshInFlight: Promise<boolean> | null = null

async function refreshSession(): Promise<boolean> {
    if (refreshInFlight) return refreshInFlight

    refreshInFlight = (async () => {
        try {
            const refreshToken = await readRefreshToken()
            if (!refreshToken) return false

            const response = await fetch(`${API_BASE}/api/auth/refresh`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ refreshToken }),
            })
            const body = (await response.json()) as ApiResponse<{
                authToken: string
                refreshToken: string
            }>

            if (body.code !== ResponseCodes.SUCCESS || !body.data) return false

            await saveSession(body.data.authToken, body.data.refreshToken)
            return true
        } catch {
            return false
        } finally {
            refreshInFlight = null
        }
    })()

    return refreshInFlight
}

async function request<T>(
    path: string,
    init: RequestInit = {},
    allowRetry = true,
): Promise<ApiResponse<T>> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)

    try {
        const token = await readAccessToken()
        const response = await fetch(`${API_BASE}${path}`, {
            ...init,
            signal: controller.signal,
            headers: {
                'content-type': 'application/json',
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...init.headers,
            },
        })

        const body = (await response.json()) as ApiResponse<T>

        if (typeof body.code === 'number' && isAuthFailure(body.code)) {
            // 한 번만 재시도한다. 무한 재시도는 갱신도 실패하는 상황에서 요청 폭풍이 된다.
            if (allowRetry && (await refreshSession())) {
                return request<T>(path, init, false)
            }
            await clearSession()
            onSessionLost?.()
        }
        return body
    } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
            return { code: ResponseCodes.UPSTREAM_TIMEOUT }
        }
        return { code: ResponseCodes.UPSTREAM_ERROR }
    } finally {
        clearTimeout(timeout)
    }
}

export function apiGet<T>(path: string, params?: Record<string, string | number | undefined>): Promise<ApiResponse<T>> {
    const query = params
        ? '?' + new URLSearchParams(
            Object.entries(params)
                .filter((e): e is [string, string | number] => e[1] !== undefined)
                .map(([k, v]) => [k, String(v)]),
        ).toString()
        : ''
    return request<T>(`${path}${query}`, { method: 'GET' })
}

export function apiPost<T>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
}

export function apiDelete<T>(path: string): Promise<ApiResponse<T>> {
    return request<T>(path, { method: 'DELETE' })
}
