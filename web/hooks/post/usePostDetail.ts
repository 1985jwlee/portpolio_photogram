'use client'

// 게시물 상세 + 댓글.

import { useCallback, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
    queryKeys, isSuccess, isEmptyResult, isTerminal, errorCodeToMessage,
    ResponseCodes, type PostView, type CommentView, type CursorPage,
} from '@photogram/client-core'
import { apiGet, apiPost } from '@/utils/api'
import { ApiError } from '@/hooks/feed/useFeed'

export interface UsePostDetailResult {
    post: PostView | null
    comments: CommentView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    /** 비공개 계정의 게시물. "삭제됨" 과 구분해 안내해야 한다. */
    restricted: boolean
    submitComment: (body: string) => void
    submitting: boolean
    submitError: string | null
}

export function usePostDetail(postId: string): UsePostDetailResult {
    const queryClient = useQueryClient()
    const [submitError, setSubmitError] = useState<string | null>(null)

    const postQuery = useQuery<PostView, ApiError>({
        queryKey: queryKeys.posts.detail(postId),
        queryFn: async () => {
            const response = await apiGet<PostView>(`/api/posts/${postId}`)
            if (!isSuccess(response.code) || !response.data) throw new ApiError(response.code)
            return response.data
        },
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    const restricted = postQuery.error?.code === ResponseCodes.NOT_VISIBLE

    const commentsQuery = useQuery<{ items: CommentView[]; empty: boolean }, ApiError>({
        queryKey: queryKeys.posts.comments(postId),
        queryFn: async () => {
            const response = await apiGet<CursorPage<CommentView>>(`/api/posts/${postId}/comments`, { limit: 30 })
            if (isEmptyResult(response.code)) return { items: [], empty: true }
            if (!isSuccess(response.code)) throw new ApiError(response.code)
            return { items: response.data?.items ?? [], empty: false }
        },
        // 볼 수 없는 게시물의 댓글은 요청하지 않는다.
        enabled: postQuery.isSuccess,
        retry: (count, error) => !isTerminal(error.code) && count < 2,
    })

    const mutation = useMutation<void, Error, string>({
        mutationFn: async (body) => {
            const response = await apiPost(`/api/posts/${postId}/comments`, { body })
            if (!isSuccess(response.code)) throw new Error(errorCodeToMessage(response.code))
        },
        onSuccess: () => {
            // 댓글 수가 게시물에도 실려 있으므로 둘 다 무효화한다.
            void queryClient.invalidateQueries({ queryKey: queryKeys.posts.comments(postId) })
            void queryClient.invalidateQueries({ queryKey: queryKeys.posts.detail(postId) })
        },
        onError: (error) => setSubmitError(error.message),
    })

    const submitComment = useCallback((body: string) => {
        const trimmed = body.trim()
        if (!trimmed) return
        setSubmitError(null)
        mutation.mutate(trimmed)
    }, [mutation])

    const emptyMessage = useMemo(() => {
        if (!commentsQuery.data) return null
        return commentsQuery.data.items.length === 0 ? '첫 댓글을 남겨보세요.' : null
    }, [commentsQuery.data])

    return {
        post: postQuery.data ?? null,
        comments: commentsQuery.data?.items ?? [],
        loading: postQuery.isPending,
        error: postQuery.error && !restricted ? postQuery.error.message : null,
        emptyMessage,
        restricted,
        submitComment,
        submitting: mutation.isPending,
        submitError,
    }
}
