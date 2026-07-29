'use client'

// 홈 타임라인.
//
// 반환 형태는 `{ posts, loading, error, emptyMessage, ... }` 로 고정한다. 컨테이너가 이
// 형태에만 의존하므로 아래 캐싱 라이브러리가 바뀌어도 컴포넌트를 고치지 않는다.

import { useCallback, useMemo } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, isEmptyResult, isSuccess, isTerminal, errorCodeToMessage,
    type CursorPage, type PostView,
} from '@photogram/client-core'
import { apiGet } from '@/utils/api'

const PAGE_SIZE = 20

export interface UseFeedResult {
    posts: PostView[]
    loading: boolean
    error: string | null
    /** 질의는 성공했고 결과가 없을 때만 채워진다. 실패 시에는 null 이다. */
    emptyMessage: string | null
    hasMore: boolean
    loadingMore: boolean
    loadMore: () => void
    refetch: () => Promise<void>
}

interface FeedPage {
    page: CursorPage<PostView>
    empty: boolean
}

/** 순수 fetcher — setState 부수효과가 없다. 캐시를 공유하는 훅과 충돌하지 않는다. */
async function fetchFeedPage(cursor: string | undefined): Promise<FeedPage> {
    const response = await apiGet<CursorPage<PostView>>('/api/feed/home', {
        cursor, limit: PAGE_SIZE,
    })

    // 코드로 분기한다. `items.length === 0` 은 실패에서도 나오므로, 둘을 합치면 장애 중에
    // "아직 게시물이 없어요" 를 보여주게 된다.
    if (isEmptyResult(response.code)) {
        return { page: { items: [], nextCursor: null }, empty: true }
    }
    if (!isSuccess(response.code)) {
        throw new ApiError(response.code)
    }
    return { page: response.data ?? { items: [], nextCursor: null }, empty: false }
}

export class ApiError extends Error {
    constructor(readonly code: number) {
        super(errorCodeToMessage(code))
        this.name = 'ApiError'
    }
}

export function useFeed(): UseFeedResult {
    const queryClient = useQueryClient()

    const query = useInfiniteQuery<FeedPage, ApiError>({
        queryKey: queryKeys.feed.home(),
        queryFn: ({ pageParam }) => fetchFeedPage(pageParam as string | undefined),
        initialPageParam: undefined,
        getNextPageParam: (last) => last.page.nextCursor ?? undefined,
        // 재시도해도 결과가 같은 오류는 즉시 포기한다. 권한 오류를 세 번 더 시도해봐야
        // 사용자만 3초 더 기다린다.
        retry: (failureCount, error) => !isTerminal(error.code) && failureCount < 2,
        staleTime: 30_000,
    })

    const posts = useMemo(
        () => query.data?.pages.flatMap((p) => p.page.items) ?? [],
        [query.data],
    )

    const emptyMessage = useMemo(() => {
        if (!query.data) return null
        const allEmpty = query.data.pages.every((p) => p.empty || p.page.items.length === 0)
        if (!allEmpty) return null
        return '팔로우한 계정의 게시물이 여기에 표시됩니다.'
    }, [query.data])

    // 참조를 고정한다. 이 함수가 effect 의존성 배열에 들어가는데, 매 렌더마다 새 참조면
    // "변경 시 refetch" effect 가 무한 루프가 된다.
    const refetch = useCallback(async () => {
        await queryClient.invalidateQueries({ queryKey: queryKeys.feed.home() })
    }, [queryClient])

    const loadMore = useCallback(() => {
        // 이미 로딩 중이면 무시한다. 스크롤 이벤트는 연달아 발화하므로 가드가 없으면
        // 같은 페이지를 여러 번 요청한다.
        if (query.hasNextPage && !query.isFetchingNextPage) {
            void query.fetchNextPage()
        }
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
