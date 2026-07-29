'use client'

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useProfile } from '@/hooks/profile/useProfile'
import { Present600Profile } from '@/components/profile/Present600Profile'

export function Container600Profile({ username }: { username: string }) {
    const router = useRouter()
    const { profile, posts, loading, error, emptyMessage, restricted, following, toggleFollow } =
        useProfile(username)

    const handleOpenPost = useCallback((postId: string) => {
        router.push(`/post/${postId}`)
    }, [router])

    return (
        <Present600Profile
            profile={profile}
            posts={posts}
            loading={loading}
            error={error}
            emptyMessage={emptyMessage}
            restricted={restricted}
            following={following}
            onToggleFollow={toggleFollow}
            onOpenPost={handleOpenPost}
        />
    )
}
