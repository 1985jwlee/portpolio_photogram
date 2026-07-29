// 알림함 (모바일).

import { useCallback, useMemo } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, isEmptyResult, isSuccess, isTerminal,
    type CursorPage, type NotificationView,
} from '@photogram/client-core'
import { apiGet, apiPost } from '@/utils/api'
import { ApiError } from './useFeed'

const PAGE_SIZE = 20

interface Page {
    page: CursorPage<NotificationView>
    empty: boolean
}

export interface UseNotificationsResult {
    items: NotificationView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    refreshing: boolean
    loadingMore: boolean
    loadMore: () => void
    refresh: () => void
    markAllRead: () => void
}

export function useNotifications(): UseNotificationsResult {
    const queryClient = useQueryClient()

    const query = useInfiniteQuery<Page, ApiError>({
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

    const refresh = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.list() })
    }, [queryClient])

    return {
        items,
        loading: query.isPending,
        error: query.error ? query.error.message : null,
        emptyMessage,
        refreshing: query.isRefetching && !query.isFetchingNextPage,
        loadingMore: query.isFetchingNextPage,
        loadMore,
        refresh,
        markAllRead: () => markAll.mutate(),
    }
}
