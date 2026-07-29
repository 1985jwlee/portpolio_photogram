import type { Metadata } from 'next'
import { Page700Notifications } from '@/pagecomponents/Page700Notifications'

export const metadata: Metadata = { title: '알림 · Photogram' }

export default function NotificationsRoute() {
    return <Page700Notifications />
}
