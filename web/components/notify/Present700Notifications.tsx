// Present 계층 — 알림함.

import type { NotificationView } from '@photogram/client-core'
import { UIAlert, UIButton, UIEmpty, UISpinner } from '@/components/ui'

interface Props {
    items: NotificationView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    hasMore: boolean
    loadingMore: boolean
    markingRead: boolean
    onLoadMore: () => void
    onMarkAllRead: () => void
    onOpen: (item: NotificationView) => void
}

/** 종류별 문구. 서버 preview 는 대상(게시물 캡션 등)이고, 동사는 여기서 붙인다. */
const VERB: Record<NotificationView['kind'], string> = {
    FOLLOW: '님이 회원님을 팔로우하기 시작했습니다.',
    FOLLOW_REQUEST: '님이 팔로우를 요청했습니다.',
    LIKE: '님이 회원님의 게시물을 좋아합니다.',
    COMMENT: '님이 댓글을 남겼습니다.',
    COMMENT_REPLY: '님이 답글을 남겼습니다.',
    MENTION: '님이 회원님을 언급했습니다.',
}

export function Present700Notifications({
    items, loading, error, emptyMessage, hasMore, loadingMore, markingRead,
    onLoadMore, onMarkAllRead, onOpen,
}: Props) {
    if (loading && items.length === 0) return <UISpinner label="알림을 불러오는 중" />
    if (error && items.length === 0) return <UIAlert tone="error">{error}</UIAlert>
    if (emptyMessage && items.length === 0) return <UIEmpty>{emptyMessage}</UIEmpty>

    return (
        <section className="pg-notify">
            <header className="pg-notify__header">
                <h1 className="pg-notify__title">알림</h1>
                <UIButton variant="ghost" loading={markingRead} onClick={onMarkAllRead}>
                    모두 읽음
                </UIButton>
            </header>

            <ul className="pg-notify__list">
                {items.map((item) => (
                    <li
                        key={item.id}
                        className={item.isRead ? 'pg-notify__item' : 'pg-notify__item pg-notify__item--unread'}
                    >
                        <button type="button" className="pg-notify__button" onClick={() => onOpen(item)}>
                            <span className="pg-notify__text">
                                <strong>{item.preview || '알 수 없는 사용자'}</strong>
                                {/* 집계된 알림은 "OO 외 N명" 으로 묶는다. aggregateCount 는 1 이면
                                    집계되지 않은 단일 알림이다. */}
                                {item.aggregateCount > 1 && ` 외 ${item.aggregateCount - 1}명`}
                                {VERB[item.kind]}
                            </span>
                            <time className="pg-notify__time" dateTime={item.createdAt}>
                                {new Date(item.createdAt).toLocaleDateString('ko-KR')}
                            </time>
                        </button>
                    </li>
                ))}
            </ul>

            {hasMore && (
                <div className="pg-notify__more">
                    <UIButton variant="ghost" loading={loadingMore} onClick={onLoadMore}>
                        더 보기
                    </UIButton>
                </div>
            )}
        </section>
    )
}
