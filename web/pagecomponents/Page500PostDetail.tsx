'use client'

import { Container500PostDetail } from '@/containers/post/Container500PostDetail'
import { Container200Shell } from '@/containers/common/Container200Shell'

export function Page500PostDetail({ postId }: { postId: string }) {
    return (
        <Container200Shell title="게시물">
            <Container500PostDetail postId={postId} />
        </Container200Shell>
    )
}
