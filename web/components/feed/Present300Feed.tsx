// Present 계층 — 피드 목록.
//
// ❌ API 호출 금지, ❌ 커스텀 훅 사용 금지.
//
// 로딩·오류·빈 결과를 각각 다르게 그린다. 셋을 하나로 합치면 사용자가 "기다리면 되는지,
// 다시 시도해야 하는지, 원래 없는 건지" 를 구분할 수 없다.

import type { PostView } from '@photogram/client-core'
import { UIAlert, UIButton, UIEmpty, UISpinner } from '@/components/ui'
import { Present300PostCard } from './Present300PostCard'

interface Props {
    posts: PostView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    /** 게시물별 동작 실패. 해당 카드 옆에 표시한다. */
    errorByPost: (postId: string) => string | null
    hasMore: boolean
    loadingMore: boolean
    onLoadMore: () => void
    onRetry: () => void
    onToggleLike: (postId: string, currentlyLiked: boolean) => void
    onOpenComments: (postId: string) => void
    onOpenProfile: (username: string) => void
}

export function Present300Feed({
    posts, loading, error, emptyMessage, errorByPost, hasMore, loadingMore,
    onLoadMore, onRetry, onToggleLike, onOpenComments, onOpenProfile,
}: Props) {
    // 첫 로딩만 전체 스피너를 그린다. 추가 로딩까지 여기 걸리면 이미 본 게시물이 사라진다.
    if (loading && posts.length === 0) return <UISpinner label="피드를 불러오는 중" />

    if (error && posts.length === 0) {
        return (
            <UIAlert tone="error">
                {error}
                {/* 재시도 경로를 반드시 준다. 오류만 띄우면 사용자가 할 수 있는 것이 없다. */}
                <UIButton variant="primary" className="pg-alert__action" onClick={onRetry}>
                    다시 시도
                </UIButton>
            </UIAlert>
        )
    }

    if (emptyMessage && posts.length === 0) return <UIEmpty>{emptyMessage}</UIEmpty>

    return (
        <div className="pg-feed">
            {/* 이미 내용이 있는 상태의 오류는 목록 위에 얹는다 — 본문을 지우지 않는다. */}
            {error && <UIAlert tone="error">{error}</UIAlert>}

            <ul className="pg-feed__list">
                {posts.map((post) => (
                    <li key={post.id} className="pg-feed__item">
                        <Present300PostCard
                            post={post}
                            actionError={errorByPost(post.id)}
                            onToggleLike={onToggleLike}
                            onOpenComments={onOpenComments}
                            onOpenProfile={onOpenProfile}
                        />
                    </li>
                ))}
            </ul>

            {hasMore && (
                <div className="pg-feed__more">
                    <UIButton variant="ghost" loading={loadingMore} onClick={onLoadMore}>
                        {loadingMore ? '불러오는 중…' : '더 보기'}
                    </UIButton>
                </div>
            )}
        </div>
    )
}
