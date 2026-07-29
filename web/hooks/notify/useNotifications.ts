'use client'

// 알림함.
//
// 목록과 미읽음 개수를 별도 질의로 둔다. 배지는 어느 화면에서나 필요한 반면 목록은
// 알림 화면에서만 쓰이므로, 하나로 묶으면 헤더 하나 그리자고 전체 목록을 받게 된다.

import { useCallback, useMemo } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, isEmptyResult, isSuccess, isTerminal,
    type CursorPage, type NotificationView,
} from '@photogram/client-core'
import { apiGet, apiPost } from '@/utils/api'
import { ApiError } from '@/hooks/feed/useFeed'

const PAGE_SIZE = 20

interface NotificationPage {
    page: CursorPage<NotificationView>
    empty: boolean
}

export interface UseNotificationsResult {
    items: NotificationView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    hasMore: boolean
    loadingMore: boolean
    loadMore: () => void
    markAllRead: () => void
    markingRead: boolean
}

export function useNotifications(): UseNotificationsResult {
    const queryClient = useQueryClient()

    const query = useInfiniteQuery<NotificationPage, ApiError>({
        queryKey: queryKeys.notifications.list(),
        queryFn: async ({ pageParam }) => {
            const response = await apiGet<CursorPage<NotificationView>>('/api/notifications', {
                cursor: pageParam as string | undefined, limit: PAGE_SIZE,
            })
            if (isEmptyResult(response.code)) return { page: { items: [], nextCursor: null }, empty: true }
            if (!isSuccess(response.code)) throw new ApiError(response.code)
            return { page: response.data ?? { items: [], nextCursor: null }, empty: false }
        },
        initialPageParam: undefined,
        getNextPageParam: (last) => last.page.nextCursor ?? undefined,
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    const markAll = useMutation<void, Error, void>({
        // ids 를 생략하면 서버가 전체를 읽음으로 만든다. 화면에 로드된 것만 보내면
        // 스크롤하지 않은 알림이 미읽음으로 남아 배지가 사라지지 않는다.
        mutationFn: async () => { await apiPost('/api/notifications/read', {}) },
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all })
        },
    })

    const items = useMemo(
        () => query.data?.pages.flatMap((p) => p.page.items) ?? [],
        [query.data],
    )

    const emptyMessage = useMemo(() => {
        if (!query.data) return null
        const allEmpty = query.data.pages.every((p) => p.empty || p.page.items.length === 0)
        return allEmpty ? '아직 알림이 없습니다.' : null
    }, [query.data])

    const loadMore = useCallback(() => {
        if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage()
    }, [query])

    const markAllRead = useCallback(() => { markAll.mutate() }, [markAll])

    return {
        items,
        loading: query.isPending,
        error: query.error ? query.error.message : null,
        emptyMessage,
        hasMore: query.hasNextPage,
        loadingMore: query.isFetchingNextPage,
        loadMore,
        markAllRead,
        markingRead: markAll.isPending,
    }
}

/**
 * 미읽음 배지.
 *
 * 실시간 프레임이 오면 무효화된다. 폴링 주기를 짧게 잡는 대신 WS 를 신뢰하되,
 * 연결이 끊긴 동안을 위해 창 포커스 복귀 시 한 번 다시 가져온다.
 */
export function useUnreadCount(): number {
    const query = useQuery<number, ApiError>({
        queryKey: queryKeys.notifications.unreadCount(),
        queryFn: async () => {
            const response = await apiGet<{ count: number }>('/api/notifications/unread-count')
            if (!isSuccess(response.code)) throw new ApiError(response.code)
            return response.data?.count ?? 0
        },
        refetchOnWindowFocus: true,
        staleTime: 30_000,
        // 실패해도 화면을 막지 않는다. 배지는 부가 정보다.
        retry: false,
    })
    return query.data ?? 0
}
