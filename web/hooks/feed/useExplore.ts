'use client'

// 탐색 피드. 홈과 같은 반환 형태를 지켜 Present 를 재사용할 수 있게 한다.
//
// 홈과 다른 점은 커서 형식뿐이다. 탐색은 전역 최신순이라 같은 밀리초에 생성된 게시물이
// 실제로 발생하므로 (createdAt, id) 복합 커서를 쓴다. 홈은 한 사용자의 팔로잉 범위라
// 그 충돌 확률이 낮아 단순 커서로 충분하다.

import { useCallback, useMemo } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, isEmptyResult, isSuccess, isTerminal,
    type CursorPage, type PostView,
} from '@photogram/client-core'
import { apiGet } from '@/utils/api'
import { ApiError } from './useFeed'

const PAGE_SIZE = 24

interface ExplorePage {
    page: CursorPage<PostView>
    empty: boolean
}

export interface UseExploreResult {
    posts: PostView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    hasMore: boolean
    loadingMore: boolean
    loadMore: () => void
    refetch: () => Promise<void>
}

async function fetchExplorePage(cursor: string | undefined): Promise<ExplorePage> {
    const response = await apiGet<CursorPage<PostView>>('/api/feed/explore', {
        cursor, limit: PAGE_SIZE,
    })
    if (isEmptyResult(response.code)) return { page: { items: [], nextCursor: null }, empty: true }
    if (!isSuccess(response.code)) throw new ApiError(response.code)
    return { page: response.data ?? { items: [], nextCursor: null }, empty: false }
}

export function useExplore(): UseExploreResult {
    const queryClient = useQueryClient()

    const query = useInfiniteQuery<ExplorePage, ApiError>({
        queryKey: queryKeys.feed.explore(),
        queryFn: ({ pageParam }) => fetchExplorePage(pageParam as string | undefined),
        initialPageParam: undefined,
        getNextPageParam: (last) => last.page.nextCursor ?? undefined,
        retry: (count, error) => !isTerminal(error.code) && count < 2,
        // 탐색은 개인화가 없어 캐시를 길게 잡아도 안전하다.
        staleTime: 120_000,
    })

    const posts = useMemo(
        () => query.data?.pages.flatMap((p) => p.page.items) ?? [],
        [query.data],
    )

    const emptyMessage = useMemo(() => {
        if (!query.data) return null
        const allEmpty = query.data.pages.every((p) => p.empty || p.page.items.length === 0)
        return allEmpty ? '아직 공개된 게시물이 없습니다.' : null
    }, [query.data])

    const refetch = useCallback(async () => {
        await queryClient.invalidateQueries({ queryKey: queryKeys.feed.explore() })
    }, [queryClient])

    const loadMore = useCallback(() => {
        if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage()
    }, [query])

    return {
        posts,
        loading: query.isPending,
        error: query.error ? query.error.message : null,
        emptyMessage,
        hasMore: query.hasNextPage,
        loadingMore: query.isFetchingNextPage,
        loadMore,
        refetch,
    }
}
