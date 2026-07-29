'use client'

// 셸 컨테이너. 미읽음 배지만 담당한다.
//
// Present200Shell 은 훅을 쓸 수 없으므로 개수는 여기서 읽어 내린다. 배지 하나 때문에
// 모든 페이지가 알림 질의를 알아야 하는 것을 막는다.

import type { ReactNode } from 'react'
import { useUnreadCount } from '@/hooks/notify/useNotifications'
import { Present200Shell } from '@/components/common/Present200Shell'

export function Container200Shell({ title, children }: { title: string; children: ReactNode }) {
    const unreadCount = useUnreadCount()

    return (
        <Present200Shell title={title} unreadCount={unreadCount}>
            {children}
        </Present200Shell>
    )
}
