'use client'

import { Container600Profile } from '@/containers/profile/Container600Profile'
import { Container200Shell } from '@/containers/common/Container200Shell'
import '@/styles/profile.css'

export function Page600Profile({ username }: { username: string }) {
    return (
        <Container200Shell title={`@${username}`}>
            <Container600Profile username={username} />
        </Container200Shell>
    )
}
