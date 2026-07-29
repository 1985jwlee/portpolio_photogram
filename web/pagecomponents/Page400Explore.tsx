'use client'

import { Container400Explore } from '@/containers/feed/Container400Explore'
import { Container200Shell } from '@/containers/common/Container200Shell'

export function Page400Explore() {
    return (
        <Container200Shell title="탐색">
            <Container400Explore />
        </Container200Shell>
    )
}
