// Present 계층.
//
// ❌ API 호출 금지, ❌ 커스텀 훅 사용 금지. props 를 받아 마크업만 그린다.
// 그래야 테스트가 렌더 하나로 끝나고, 같은 컴포넌트를 다른 데이터 출처에 붙일 수 있다.

import { pickVariant, type PostView } from '@photogram/client-core'
import { UIAlert, UIAvatar, UIButton, UICard, UIImage } from '@/components/ui'

interface Props {
    post: PostView
    /** 이 게시물에 대한 동작 실패. null 이면 표시하지 않는다. */
    actionError: string | null
    onToggleLike: (postId: string, currentlyLiked: boolean) => void
    onOpenComments: (postId: string) => void
    onOpenProfile: (username: string) => void
}

export function Present300PostCard({ post, actionError, onToggleLike, onOpenComments, onOpenProfile }: Props) {
    const cover = post.media[0]
    const variant = cover ? pickVariant(cover, 'MEDIUM') : null
    // 미디어 처리 전에도 게시물은 존재한다. 작성자가 자기 글이 사라진 것처럼 느끼지 않도록
    // 플레이스홀더를 그린다.
    const processing = post.status === 'PENDING_MEDIA' || variant === null

    return (
        <UICard className="pg-post">
            <header className="pg-post__header">
                <UIButton
                    variant="ghost"
                    className="pg-post__author"
                    onClick={() => onOpenProfile(post.author.username)}
                >
                    <UIAvatar src={post.author.avatarUrl} alt={post.author.displayName} size={32} />
                    <span className="pg-post__username">{post.author.username}</span>
                </UIButton>
                {post.location && <span className="pg-post__location">{post.location}</span>}
            </header>

            {processing ? (
                <div className="pg-post__placeholder" role="img" aria-label="이미지 처리 중">
                    <span className="pg-post__placeholder-text">이미지를 준비하고 있습니다…</span>
                </div>
            ) : (
                <UIImage
                    className="pg-post__image"
                    src={variant.url}
                    width={variant.width}
                    height={variant.height}
                    // 캡션을 대체 텍스트로 쓴다. 없으면 작성자를 밝혀 적어도 맥락은 준다.
                    alt={post.caption ?? `${post.author.displayName}의 게시물`}
                />
            )}

            <div className="pg-post__actions">
                <UIButton
                    variant="ghost"
                    className={post.likedByMe ? 'pg-like pg-like--on' : 'pg-like'}
                    // 토글 버튼은 상태를 노출해야 한다. 아이콘 색만 바꾸면 스크린리더가
                    // 눌린 상태인지 알 수 없다.
                    aria-pressed={post.likedByMe}
                    aria-label={post.likedByMe ? '좋아요 취소' : '좋아요'}
                    onClick={() => onToggleLike(post.id, post.likedByMe)}
                >
                    ♥
                </UIButton>
                <UIButton variant="ghost" aria-label="댓글 보기" onClick={() => onOpenComments(post.id)}>
                    💬
                </UIButton>
            </div>

            {/* 실패는 그 카드 안에 둔다. 목록 상단 배너는 어느 게시물 얘기인지 알려주지 못한다. */}
            {actionError && <UIAlert tone="error">{actionError}</UIAlert>}

            <footer className="pg-post__meta">
                <p className="pg-post__counts">
                    좋아요 {post.likeCount.toLocaleString('ko-KR')}개
                    {post.commentCount > 0 && ` · 댓글 ${post.commentCount.toLocaleString('ko-KR')}개`}
                </p>
                {post.caption && (
                    <p className="pg-post__caption">
                        <strong>{post.author.username}</strong> {post.caption}
                    </p>
                )}
                <time className="pg-post__time" dateTime={post.createdAt}>
                    {formatRelative(post.createdAt)}
                </time>
            </footer>
        </UICard>
    )
}

/**
 * 상대 시각 표기.
 *
 * Intl.RelativeTimeFormat 을 쓴다. 직접 문자열을 조립하면 로케일마다 어순과 복수형이
 * 달라서 결국 언어별 분기가 코드에 쌓인다.
 */
function formatRelative(iso: string): string {
    const then = new Date(iso).getTime()
    if (Number.isNaN(then)) return ''

    const diffSeconds = Math.round((then - Date.now()) / 1000)
    const formatter = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' })

    const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
        ['year', 31_536_000], ['month', 2_592_000], ['day', 86_400],
        ['hour', 3_600], ['minute', 60],
    ]
    for (const [unit, seconds] of units) {
        if (Math.abs(diffSeconds) >= seconds) {
            return formatter.format(Math.round(diffSeconds / seconds), unit)
        }
    }
    return formatter.format(diffSeconds, 'second')
}
