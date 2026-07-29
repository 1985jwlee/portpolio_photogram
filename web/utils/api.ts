// HTTP 클라이언트.
//
// 모든 호출이 같은 오리진(`/api/...`)이고 BFF 를 거친다. `credentials: 'include'` 로
// HttpOnly 세션 쿠키가 자동 전송된다 — 이 코드가 들고 있는 토큰이 없다는 것이 핵심이다.
// 없는 것은 유출될 수 없다.

import { ResponseCodes, isAuthFailure, type ApiResponse } from '@photogram/client-core'

let onUnauthenticated: (() => void) | null = null

/** 인증 컨텍스트가 1회 등록한다. 인터셉터가 React 상태를 import 하지 않게 하기 위해서다. */
export function setUnauthenticatedHandler(handler: () => void): void {
    onUnauthenticated = handler
}

const DEFAULT_TIMEOUT_MS = 15_000

async function request<T>(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
): Promise<ApiResponse<T>> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS)

    try {
        const response = await fetch(path, {
            ...init,
            credentials: 'include',
            signal: controller.signal,
            headers: {
                'content-type': 'application/json',
                ...init.headers,
            },
        })

        const body = (await response.json()) as ApiResponse<T>

        // 200 이면서 인증 실패 코드를 담고 있으면 세션이 끊긴 것이다. 여기서 한 번 처리해
        // 화면마다 리다이렉트를 다시 구현하지 않게 한다.
        if (typeof body.code === 'number' && isAuthFailure(body.code)) {
            onUnauthenticated?.()
        }
        return body
    } catch (error) {
        // 전송 실패를 같은 봉투로 접는다. 호출부가 try/catch 와 코드 검사를 둘 다 하지
        // 않고 한 가지 형태만 다루면 된다.
        if (error instanceof DOMException && error.name === 'AbortError') {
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
                .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
                .map(([key, value]) => [key, String(value)]),
        ).toString()
        : ''
    return request<T>(`${path}${query}`, { method: 'GET' })
}

export function apiPost<T>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
}

export function apiPatch<T>(path: string, body?: unknown): Promise<ApiResponse<T>> {
    return request<T>(path, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body) })
}

export function apiDelete<T>(path: string): Promise<ApiResponse<T>> {
    return request<T>(path, { method: 'DELETE' })
}
