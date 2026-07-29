'use client'

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { usePostDetail } from '@/hooks/post/usePostDetail'
import { usePostActions } from '@/hooks/post/usePostActions'
import { Present500PostDetail } from '@/components/post/Present500PostDetail'

export function Container500PostDetail({ postId }: { postId: string }) {
    const router = useRouter()
    const {
        post, comments, loading, error, emptyMessage, restricted,
        submitComment, submitting, submitError,
    } = usePostDetail(postId)
    const { toggleLike, errorOf } = usePostActions()

    const handleOpenProfile = useCallback((username: string) => {
        router.push(`/profile/${username}`)
    }, [router])

    return (
        <Present500PostDetail
            post={post}
            comments={comments}
            loading={loading}
            error={error}
            emptyMessage={emptyMessage}
            restricted={restricted}
            actionError={errorOf(postId)}
            submitting={submitting}
            submitError={submitError}
            onSubmitComment={submitComment}
            onToggleLike={toggleLike}
            onOpenProfile={handleOpenProfile}
        />
    )
}
