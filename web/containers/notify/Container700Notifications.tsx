'use client'

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import type { NotificationView } from '@photogram/client-core'
import { useNotifications } from '@/hooks/notify/useNotifications'
import { Present700Notifications } from '@/components/notify/Present700Notifications'

export function Container700Notifications() {
    const router = useRouter()
    const {
        items, loading, error, emptyMessage, hasMore, loadingMore,
        loadMore, markAllRead, markingRead,
    } = useNotifications()

    const handleOpen = useCallback((item: NotificationView) => {
        // 게시물이 있으면 그 상세로, 없으면(팔로우류) 행위자 프로필로 간다.
        // 알림함은 목적지가 종류마다 다르므로 카드 자체는 링크로 만들지 않는다.
        if (item.postId) {
            router.push(`/post/${item.postId}`)
            return
        }
        router.push(`/profile/${item.actorId}`)
    }, [router])

    return (
        <Present700Notifications
            items={items}
            loading={loading}
            error={error}
            emptyMessage={emptyMessage}
            hasMore={hasMore}
            loadingMore={loadingMore}
            markingRead={markingRead}
            onLoadMore={loadMore}
            onMarkAllRead={markAllRead}
            onOpen={handleOpen}
        />
    )
}
