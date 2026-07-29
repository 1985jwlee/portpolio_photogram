'use client'

// 좋아요·팔로우 등 즉시 반응이 필요한 동작.
//
// 낙관적 갱신을 쓴다. 좋아요는 왕복이 100ms 여도 더블탭 애니메이션이 그만큼 늦으면
// 눌리지 않은 것처럼 느껴진다. 대신 실패 시 되돌리는 경로를 반드시 둔다 —
// 되돌리지 않으면 화면과 서버가 영구히 어긋난다.

import { useCallback, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, invalidationsForLike, isSuccess, errorCodeToMessage,
    ResponseCodes, type PostView, type CursorPage,
} from '@photogram/client-core'
import { apiPost, apiDelete } from '@/utils/api'

interface LikeVariables {
    postId: string
    liked: boolean
}

/** 캐시에 들어 있는 무한 스크롤 페이지 구조. */
interface CachedPages {
    pages: Array<{ page: CursorPage<PostView>; empty: boolean }>
    pageParams: unknown[]
}

export interface UsePostActionsResult {
    toggleLike: (postId: string, currentlyLiked: boolean) => void
    liking: boolean
    /** 게시물별 오류. 목록에서는 전역 배너로 띄우면 어느 항목이 실패했는지 알 수 없다. */
    errorOf: (postId: string) => string | null
    clearError: (postId: string) => void
}

export function usePostActions(): UsePostActionsResult {
    const queryClient = useQueryClient()
    const [errors, setErrors] = useState<Record<string, string>>({})

    const mutation = useMutation<void, Error, LikeVariables, { snapshot: unknown }>({
        mutationFn: async ({ postId, liked }) => {
            const response = liked
                ? await apiPost(`/api/posts/${postId}/like`)
                : await apiDelete(`/api/posts/${postId}/like`)

            if (!isSuccess(response.code)) {
                // 서버가 멱등하므로 "이미 눌림" 은 성공으로 볼 수도 있지만, 그 외의 실패는
                // 사용자에게 알려야 한다.
                throw new Error(
                    response.code === ResponseCodes.RESOURCE_CONFLICT
                        ? '잠시 후 다시 시도해 주세요.'
                        : errorCodeToMessage(response.code),
                )
            }
        },

        onMutate: async ({ postId, liked }) => {
            // 진행 중인 refetch 를 멈춘다. 그대로 두면 낙관적 갱신 직후 도착한 옛 응답이
            // 그것을 덮어써 버튼이 되돌아가는 것처럼 보인다.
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
                                        // 카운트도 함께 움직인다. 하트만 채워지고 숫자가
                                        // 그대로면 사용자는 반영이 안 됐다고 읽는다.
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

            // 스냅샷으로 되돌린다. 이 경로가 없으면 실패한 좋아요가 화면에 영구히 남는다.
            if (!context?.snapshot) return
            for (const [key, value] of context.snapshot as Array<[readonly unknown[], unknown]>) {
                queryClient.setQueryData(key, value)
            }
        },

        onSettled: (_data, _error, variables) => {
            // 성공이든 실패든 서버 값으로 맞춘다. 낙관적 값은 근사치이고,
            // 다른 사용자의 좋아요가 그 사이 반영됐을 수 있다.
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

    const clearError = useCallback((postId: string) => {
        setErrors((prev) => {
            const next = { ...prev }
            delete next[postId]
            return next
        })
    }, [])

    return { toggleLike, liking: mutation.isPending, errorOf, clearError }
}
