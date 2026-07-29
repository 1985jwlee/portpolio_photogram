// 좋아요 (모바일). 웹과 같은 낙관적 갱신 + 스냅샷 롤백.

import { useCallback, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, invalidationsForLike, isSuccess, errorCodeToMessage,
    type PostView, type CursorPage,
} from '@photogram/client-core'
import { apiPost, apiDelete } from '@/utils/api'

interface CachedPages {
    pages: Array<{ page: CursorPage<PostView>; empty: boolean }>
    pageParams: unknown[]
}

export interface UsePostActionsResult {
    toggleLike: (postId: string, currentlyLiked: boolean) => void
    errorOf: (postId: string) => string | null
}

export function usePostActions(): UsePostActionsResult {
    const queryClient = useQueryClient()
    const [errors, setErrors] = useState<Record<string, string>>({})

    const mutation = useMutation<void, Error, { postId: string; liked: boolean }, { snapshot: unknown }>({
        mutationFn: async ({ postId, liked }) => {
            const response = liked
                ? await apiPost(`/api/posts/${postId}/like`)
                : await apiDelete(`/api/posts/${postId}/like`)
            if (!isSuccess(response.code)) throw new Error(errorCodeToMessage(response.code))
        },

        onMutate: async ({ postId, liked }) => {
            await queryClient.cancelQueries({ queryKey: queryKeys.feed.all })
            const snapshot = queryClient.getQueriesData({ queryKey: queryKeys.feed.all })

            queryClient.setQueriesData<CachedPages>({ queryKey: queryKeys.feed.all }, (old) => {
                if (!old?.pages) return old
                return {
                    ...old,
                    pages: old.pages.map((entry) => ({
                        ...entry,
                        page: {
                            ...entry.page,
                            items: entry.page.items.map((post) =>
                                post.id === postId
                                    ? {
                                        ...post,
                                        likedByMe: liked,
                                        likeCount: Math.max(0, post.likeCount + (liked ? 1 : -1)),
                                    }
                                    : post,
                            ),
                        },
                    })),
                }
            })

            return { snapshot }
        },

        onError: (error, variables, context) => {
            setErrors((prev) => ({ ...prev, [variables.postId]: error.message }))
            if (!context?.snapshot) return
            for (const [key, value] of context.snapshot as Array<[readonly unknown[], unknown]>) {
                queryClient.setQueryData(key, value)
            }
        },

        onSettled: (_data, _error, variables) => {
            for (const key of invalidationsForLike(variables.postId)) {
                void queryClient.invalidateQueries({ queryKey: key })
            }
        },
    })

    const toggleLike = useCallback((postId: string, currentlyLiked: boolean) => {
        setErrors((prev) => {
            const next = { ...prev }
            delete next[postId]
            return next
        })
        mutation.mutate({ postId, liked: !currentlyLiked })
    }, [mutation])

    const errorOf = useCallback((postId: string) => errors[postId] ?? null, [errors])

    return { toggleLike, errorOf }
}
