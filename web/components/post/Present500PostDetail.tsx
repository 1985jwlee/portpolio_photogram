// Present 계층 — 게시물 상세.
//
// ❌ API 호출 금지, ❌ 커스텀 훅 사용 금지.

import { useState, type FormEvent } from 'react'
import type { CommentView, PostView } from '@photogram/client-core'
import { UIAlert, UIAvatar, UIButton, UIEmpty, UISpinner } from '@/components/ui'
import { Present300PostCard } from '@/components/feed/Present300PostCard'

const MAX_COMMENT = 500

interface Props {
    post: PostView | null
    comments: CommentView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    restricted: boolean
    actionError: string | null
    submitting: boolean
    submitError: string | null
    onSubmitComment: (body: string) => void
    onToggleLike: (postId: string, currentlyLiked: boolean) => void
    onOpenProfile: (username: string) => void
}

export function Present500PostDetail({
    post, comments, loading, error, emptyMessage, restricted, actionError,
    submitting, submitError, onSubmitComment, onToggleLike, onOpenProfile,
}: Props) {
    const [draft, setDraft] = useState('')

    if (loading) return <UISpinner label="게시물을 불러오는 중" />

    // 비공개는 오류가 아니다. "없음" 으로 보여주면 사용자가 링크가 깨졌다고 오해한다.
    if (restricted) {
        return (
            <UIEmpty>
                비공개 계정의 게시물입니다. 팔로우 승인 후 볼 수 있습니다.
            </UIEmpty>
        )
    }

    if (error || !post) return <UIAlert tone="error">{error ?? '게시물을 찾을 수 없습니다.'}</UIAlert>

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        onSubmitComment(draft)
        // 낙관적으로 비운다. 실패해도 submitError 로 알리므로 입력이 사라져 곤란해지지 않는다.
        setDraft('')
    }

    return (
        <article className="pg-detail">
            <Present300PostCard
                post={post}
                actionError={actionError}
                onToggleLike={onToggleLike}
                // 상세에서 다시 상세로 갈 일은 없다. 댓글 입력으로 초점만 옮긴다.
                onOpenComments={() => document.getElementById('comment-body')?.focus()}
                onOpenProfile={onOpenProfile}
            />

            <section className="pg-detail__comments" aria-label="댓글">
                {emptyMessage && comments.length === 0 ? (
                    <UIEmpty>{emptyMessage}</UIEmpty>
                ) : (
                    <ul className="pg-detail__list">
                        {comments.map((comment) => (
                            <li key={comment.id} className="pg-detail__comment">
                                <UIAvatar
                                    src={comment.author.avatarUrl}
                                    alt={comment.author.displayName}
                                    size={24}
                                />
                                <div className="pg-detail__comment-body">
                                    <button
                                        type="button"
                                        className="pg-detail__comment-author"
                                        onClick={() => onOpenProfile(comment.author.username)}
                                    >
                                        {comment.author.username}
                                    </button>
                                    <span className="pg-detail__comment-text">{comment.body}</span>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}

                {submitError && <UIAlert tone="error">{submitError}</UIAlert>}

                <form className="pg-detail__form" onSubmit={handleSubmit}>
                    <label className="pg-sr-only" htmlFor="comment-body">댓글 입력</label>
                    <input
                        id="comment-body"
                        className="pg-detail__input"
                        type="text"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder="댓글 달기…"
                        maxLength={MAX_COMMENT}
                    />
                    <UIButton
                        variant="primary"
                        type="submit"
                        loading={submitting}
                        // 공백만 있는 댓글은 서버가 거절한다. 왕복 전에 막는다.
                        disabled={draft.trim().length === 0}
                    >
                        게시
                    </UIButton>
                </form>
            </section>
        </article>
    )
}
