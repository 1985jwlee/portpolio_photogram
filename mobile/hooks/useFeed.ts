// 피드 훅 (모바일).
//
// 웹과 같은 반환 형태를 지킨다. 화면 코드는 다르지만 "무엇이 로딩이고 무엇이 빈 결과인가"
// 의 판정은 같아야 한다 — 다르면 한쪽 플랫폼만 조용히 잘못된 안내를 보여준다.

import { useCallback, useMemo } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, isEmptyResult, isSuccess, isTerminal, errorCodeToMessage,
    type CursorPage, type PostView,
} from '@photogram/client-core'
import { apiGet } from '@/utils/api'

const PAGE_SIZE = 10

export class ApiError extends Error {
    constructor(readonly code: number) { super(errorCodeToMessage(code)) }
}

interface FeedPage {
    page: CursorPage<PostView>
    empty: boolean
}

export interface UseFeedResult {
    posts: PostView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    hasMore: boolean
    loadingMore: boolean
    refreshing: boolean
    loadMore: () => void
    refresh: () => void
}

export function useFeed(): UseFeedResult {
    const queryClient = useQueryClient()

    const query = useInfiniteQuery<FeedPage, ApiError>({
        queryKey: queryKeys.feed.home(),
        queryFn: async ({ pageParam }) => {
            const response = await apiGet<CursorPage<PostView>>('/api/feed/home', {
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

    const posts = useMemo(
        () => query.data?.pages.flatMap((p) => p.page.items) ?? [],
        [query.data],
    )

    const emptyMessage = useMemo(() => {
        if (!query.data) return null
        const allEmpty = query.data.pages.every((p) => p.empty || p.page.items.length === 0)
        return allEmpty ? '팔로우한 계정의 게시물이 여기에 표시됩니다.' : null
    }, [query.data])

    const loadMore = useCallback(() => {
        if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage()
    }, [query])

    const refresh = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.feed.home() })
    }, [queryClient])

    return {
        posts,
        loading: query.isPending,
        error: query.error ? query.error.message : null,
        emptyMessage,
        hasMore: query.hasNextPage,
        loadingMore: query.isFetchingNextPage,
        // 당겨서 새로고침은 첫 로딩과 구분한다. 같이 묶으면 새로고침 중에 목록이 사라진다.
        refreshing: query.isRefetching && !query.isFetchingNextPage,
        loadMore,
        refresh,
    }
}
