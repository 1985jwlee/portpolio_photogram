'use client'

import '@/styles/notify.css'
import { Container700Notifications } from '@/containers/notify/Container700Notifications'
import { Container200Shell } from '@/containers/common/Container200Shell'

export function Page700Notifications() {
    return (
        <Container200Shell title="알림">
            <Container700Notifications />
        </Container200Shell>
    )
}
