// 알림 조회 서비스.
//
// notify 스키마는 notification-service 가 단독 소유한다(ADR 0001). 여기서 그 테이블을
// 직접 읽으면 경계가 사라지므로, 소유자의 내부 API 를 호출하고 응답을 공개 계약으로 옮긴다.
//
// 이 서비스는 조회 전용이다. 알림 *생성* 은 여전히 Kafka 이벤트로만 일어난다 —
// api 가 알림을 직접 만들면 재시도·중복 제거가 두 곳으로 갈라진다.

import { singleton } from 'tsyringe'
import { env } from '@/configs/configs.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import { consoleLogError } from '@/coremodules/helper.coremodule.ts'

export interface NotificationItem {
    id: string
    kind: string
    actorId: string
    postId: string | null
    commentId: string | null
    preview: string
    aggregateCount: number
    isRead: boolean
    createdAt: string
    updatedAt: string
}

export interface NotificationPage {
    items: NotificationItem[]
    nextCursor: string | null
}

interface UpstreamPage {
    items?: NotificationItem[]
    nextCursor?: string | null
}

@singleton()
export class NotificationService {
    private readonly base = env.notification.baseUrl.replace(/\/+$/, '')

    async readList(userId: string, cursor?: string, limit = 20): Promise<ApiResult<NotificationPage>> {
        const params = new URLSearchParams({ recipientId: userId, limit: String(limit) })
        if (cursor) params.set('cursor', cursor)

        const result = await this.call<UpstreamPage>(`/internal/notifications/?${params}`)
        if (result.code !== ResponseCodes.SUCCESS || !result.data) return { code: result.code }

        const items = result.data.items ?? []
        // 빈 목록은 실패가 아니다. EMPTY_RESULT 로 구분해야 클라이언트가 "아직 알림이
        // 없어요" 와 "불러오지 못했어요" 를 다르게 보여줄 수 있다.
        if (items.length === 0) return { code: ResponseCodes.EMPTY_RESULT }

        return {
            code: ResponseCodes.SUCCESS,
            data: { items, nextCursor: result.data.nextCursor ?? null },
        }
    }

    async readUnreadCount(userId: string): Promise<ApiResult<{ count: number }>> {
        const params = new URLSearchParams({ recipientId: userId })
        const result = await this.call<{ count?: number }>(`/internal/notifications/unread-count?${params}`)
        if (result.code !== ResponseCodes.SUCCESS) return { code: result.code }
        return { code: ResponseCodes.SUCCESS, data: { count: result.data?.count ?? 0 } }
    }

    /** ids 가 비면 전체 읽음. 수신자 판정은 상류가 하므로 여기서 userId 를 위조할 수 없다. */
    async markRead(userId: string, ids: string[]): Promise<ApiResult<{ updated: number }>> {
        const result = await this.call<{ updated?: number }>('/internal/notifications/read', {
            method: 'POST',
            body: JSON.stringify({ recipientId: userId, ids }),
        })
        if (result.code !== ResponseCodes.SUCCESS) return { code: result.code }
        return { code: ResponseCodes.SUCCESS, data: { updated: result.data?.updated ?? 0 } }
    }

    /**
     * 내부 API 호출.
     *
     * 상류 장애를 UPSTREAM_ERROR/UPSTREAM_TIMEOUT 으로 번역한다. 그대로 500 을 흘리면
     * 클라이언트가 재시도해도 되는 상황인지 알 수 없다.
     */
    private async call<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
        // 타임아웃이 없으면 상류가 멈췄을 때 이쪽 요청도 함께 매달린다.
        const abort = AbortSignal.timeout(env.notification.timeoutMs)

        try {
            const response = await fetch(`${this.base}${path}`, {
                ...init,
                signal: abort,
                headers: {
                    'content-type': 'application/json',
                    'X-Internal-Key': env.notification.internalKey,
                    ...init.headers,
                },
            })

            if (response.status === 401) {
                // 키 불일치는 설정 사고다. 사용자 오류로 보이지 않게 별도로 남긴다.
                consoleLogError('NotificationService', new Error('내부 키 거절 — api 와 notification-service 설정 불일치'))
                return { code: ResponseCodes.UPSTREAM_ERROR }
            }
            if (!response.ok) return { code: ResponseCodes.UPSTREAM_ERROR }

            return { code: ResponseCodes.SUCCESS, data: await response.json() as T }
        } catch (e) {
            if (e instanceof Error && e.name === 'TimeoutError') {
                return { code: ResponseCodes.UPSTREAM_TIMEOUT }
            }
            consoleLogError('NotificationService.call', e)
            return { code: ResponseCodes.UPSTREAM_ERROR }
        }
    }
}
