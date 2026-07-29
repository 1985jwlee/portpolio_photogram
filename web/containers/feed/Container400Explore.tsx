'use client'

// 탐색 컨테이너. 홈과 같은 Present 를 재사용한다 — 데이터 출처만 다르고 표시 방식은 같다.

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useExplore } from '@/hooks/feed/useExplore'
import { usePostActions } from '@/hooks/post/usePostActions'
import { useAuth } from '@/contexts/AuthContext'
import { Present300Feed } from '@/components/feed/Present300Feed'

export function Container400Explore() {
    const router = useRouter()
    const { signedIn } = useAuth()
    const { posts, loading, error, emptyMessage, hasMore, loadingMore, loadMore, refetch } = useExplore()
    const { toggleLike, errorOf } = usePostActions()

    const handleToggleLike = useCallback((postId: string, currentlyLiked: boolean) => {
        // 비로그인 사용자는 탐색을 볼 수 있지만 좋아요는 못 누른다. 서버가 막지만
        // 여기서 먼저 안내하는 편이 401 을 보는 것보다 낫다.
        if (!signedIn) {
            router.push('/login?next=/explore')
            return
        }
        toggleLike(postId, currentlyLiked)
    }, [signedIn, router, toggleLike])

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
            onRetry={() => void refetch()}
            onToggleLike={handleToggleLike}
            onOpenComments={(postId) => router.push(`/post/${postId}`)}
            onOpenProfile={(username) => router.push(`/profile/${username}`)}
        />
    )
}
