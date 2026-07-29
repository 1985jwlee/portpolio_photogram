'use client'

// Container 계층.
//
// 훅을 호출하고 상태를 들고 Present 에 props 로 내린다. return 은 **Present 하나**여야
// 한다 — 감싸는 div 조차 두지 않는다. 컨테이너가 마크업을 직접 그리기 시작하면
// "이 요소가 어디 있는가" 에 답이 두 개가 된다.

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useFeed } from '@/hooks/feed/useFeed'
import { usePostActions } from '@/hooks/post/usePostActions'
import { Present300Feed } from '@/components/feed/Present300Feed'

export function Container300Feed() {
    const router = useRouter()
    const { posts, loading, error, emptyMessage, hasMore, loadingMore, loadMore, refetch } = useFeed()
    const { toggleLike, errorOf } = usePostActions()

    const handleOpenComments = useCallback((postId: string) => {
        router.push(`/post/${postId}`)
    }, [router])

    const handleOpenProfile = useCallback((username: string) => {
        router.push(`/profile/${username}`)
    }, [router])

    const handleRetry = useCallback(() => {
        void refetch()
    }, [refetch])

    return (
        <Present300Feed
            posts={posts}
            loading={loading}
            error={error}
            emptyMessage={emptyMessage}
            errorByPost={errorOf}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
            onRetry={handleRetry}
            onToggleLike={toggleLike}
            onOpenComments={handleOpenComments}
            onOpenProfile={handleOpenProfile}
        />
    )
}
