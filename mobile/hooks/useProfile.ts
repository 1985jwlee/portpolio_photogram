// 프로필 (모바일).

import { useQuery } from '@tanstack/react-query'
import {
    queryKeys, isSuccess, isTerminal, ResponseCodes,
    type ProfileView, type CursorPage, type PostView,
} from '@photogram/client-core'
import { apiGet } from '@/utils/api'
import { ApiError } from './useFeed'

export interface UseProfileResult {
    profile: ProfileView | null
    posts: PostView[]
    loading: boolean
    error: string | null
    /** 비공개 계정이라 게시물을 볼 수 없는 상태. 프로필 자체는 보인다. */
    locked: boolean
}

export function useProfile(username: string): UseProfileResult {
    const profileQuery = useQuery<ProfileView, ApiError>({
        queryKey: queryKeys.profiles.detail(username),
        queryFn: async () => {
            const response = await apiGet<ProfileView>(`/api/users/${username}`)
            if (!isSuccess(response.code) || !response.data) throw new ApiError(response.code)
            return response.data
        },
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    const postsQuery = useQuery<{ items: PostView[]; locked: boolean }, ApiError>({
        queryKey: queryKeys.posts.byAuthor(username),
        queryFn: async () => {
            const response = await apiGet<CursorPage<PostView>>(`/api/users/${username}/posts`, { limit: 30 })
            // 비공개는 오류가 아니다. 프로필 헤더는 보여주고 격자만 잠근다 —
            // 팔로우 요청을 보낼 수 있는 상황임을 알려야 한다.
            if (response.code === ResponseCodes.NOT_VISIBLE) return { items: [], locked: true }
            if (!isSuccess(response.code)) throw new ApiError(response.code)
            return { items: response.data?.items ?? [], locked: false }
        },
        enabled: profileQuery.isSuccess,
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    return {
        profile: profileQuery.data ?? null,
        posts: postsQuery.data?.items ?? [],
        loading: profileQuery.isPending,
        error: profileQuery.error ? profileQuery.error.message : null,
        locked: postsQuery.data?.locked ?? false,
    }
}
