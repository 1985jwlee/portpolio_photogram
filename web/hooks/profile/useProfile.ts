'use client'

// 프로필 조회 + 팔로우.

import { useCallback, useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, invalidationsForFollow, isSuccess, isEmptyResult, isTerminal,
    errorCodeToMessage, ResponseCodes, type ProfileView, type CursorPage, type PostView,
} from '@photogram/client-core'
import { apiGet, apiPost, apiDelete } from '@/utils/api'
import { ApiError } from '@/hooks/feed/useFeed'

export interface UseProfileResult {
    profile: ProfileView | null
    posts: PostView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    /** 비공개 계정이라 게시물을 볼 수 없는 상태. "없음" 과 구분해야 안내 문구가 달라진다. */
    restricted: boolean
    toggleFollow: () => void
    following: boolean
}

export function useProfile(username: string): UseProfileResult {
    const queryClient = useQueryClient()

    const profileQuery = useQuery<ProfileView, ApiError>({
        queryKey: queryKeys.profiles.detail(username),
        queryFn: async () => {
            const response = await apiGet<ProfileView>(`/api/users/${encodeURIComponent(username)}`)
            if (!isSuccess(response.code) || !response.data) throw new ApiError(response.code)
            return response.data
        },
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    const canViewPosts = profileQuery.data?.canViewPosts ?? false

    const postsQuery = useQuery<{ items: PostView[]; empty: boolean }, ApiError>({
        queryKey: queryKeys.posts.byAuthor(username),
        queryFn: async () => {
            const response = await apiGet<CursorPage<PostView>>(
                `/api/posts/by/${encodeURIComponent(username)}`, { limit: 24 },
            )
            if (isEmptyResult(response.code)) return { items: [], empty: true }
            if (!isSuccess(response.code)) throw new ApiError(response.code)
            return { items: response.data?.items ?? [], empty: false }
        },
        // 볼 수 없는 프로필의 게시물은 요청하지 않는다. 어차피 NOT_VISIBLE 이 오는데
        // 그 왕복이 사용자에게 보이는 지연으로만 남는다.
        enabled: canViewPosts,
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    const followMutation = useMutation<void, Error, boolean>({
        mutationFn: async (shouldFollow) => {
            const path = `/api/users/${encodeURIComponent(username)}/follow`
            const response = shouldFollow ? await apiPost(path) : await apiDelete(path)
            if (!isSuccess(response.code)) throw new Error(errorCodeToMessage(response.code))
        },
        onSettled: () => {
            for (const key of invalidationsForFollow(username)) {
                void queryClient.invalidateQueries({ queryKey: key })
            }
        },
    })

    const toggleFollow = useCallback(() => {
        const current = profileQuery.data?.relation.following ?? false
        followMutation.mutate(!current)
    }, [profileQuery.data, followMutation])

    const emptyMessage = useMemo(() => {
        if (!canViewPosts) return null
        if (!postsQuery.data) return null
        return postsQuery.data.items.length === 0 ? '아직 게시물이 없습니다.' : null
    }, [canViewPosts, postsQuery.data])

    const notVisible = profileQuery.error?.code === ResponseCodes.NOT_VISIBLE

    return {
        profile: profileQuery.data ?? null,
        posts: postsQuery.data?.items ?? [],
        loading: profileQuery.isPending,
        error: profileQuery.error && !notVisible ? profileQuery.error.message : null,
        emptyMessage,
        restricted: notVisible || (profileQuery.data !== undefined && !canViewPosts),
        toggleFollow,
        following: profileQuery.data?.relation.following ?? false,
    }
}
