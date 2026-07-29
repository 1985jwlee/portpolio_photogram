// Present 계층 — 프로필.
//
// ❌ API 호출 금지, ❌ 커스텀 훅 사용 금지.

import { pickVariant, type PostView, type ProfileView } from '@photogram/client-core'
import { UIAlert, UIAvatar, UIButton, UIEmpty, UIImage, UISpinner } from '@/components/ui'

interface Props {
    profile: ProfileView | null
    posts: PostView[]
    loading: boolean
    error: string | null
    emptyMessage: string | null
    restricted: boolean
    following: boolean
    onToggleFollow: () => void
    onOpenPost: (postId: string) => void
}

export function Present600Profile({
    profile, posts, loading, error, emptyMessage, restricted, following,
    onToggleFollow, onOpenPost,
}: Props) {
    if (loading) return <UISpinner label="프로필을 불러오는 중" />
    if (error) return <UIAlert tone="error">{error}</UIAlert>
    if (!profile) return <UIEmpty>계정을 찾을 수 없습니다.</UIEmpty>

    return (
        <div className="pg-profile">
            <header className="pg-profile__header">
                <UIAvatar src={profile.avatarUrl} alt={profile.displayName} size={88} />

                <div className="pg-profile__meta">
                    <div className="pg-profile__title">
                        <h1 className="pg-profile__username">{profile.username}</h1>
                        {!profile.isSelf && (
                            <UIButton
                                variant={following ? 'ghost' : 'primary'}
                                onClick={onToggleFollow}
                            >
                                {/* 세 상태를 구분한다. "요청됨" 을 "팔로잉" 으로 뭉치면
                                    사용자가 승인을 기다리는 중인지 알 수 없다. */}
                                {following ? '팔로잉' : profile.relation.requested ? '요청됨' : '팔로우'}
                            </UIButton>
                        )}
                    </div>

                    <dl className="pg-profile__counts">
                        <div><dt>게시물</dt><dd>{profile.postCount.toLocaleString('ko-KR')}</dd></div>
                        <div><dt>팔로워</dt><dd>{profile.followerCount.toLocaleString('ko-KR')}</dd></div>
                        <div><dt>팔로잉</dt><dd>{profile.followingCount.toLocaleString('ko-KR')}</dd></div>
                    </dl>

                    <p className="pg-profile__name">{profile.displayName}</p>
                    {profile.bio && <p className="pg-profile__bio">{profile.bio}</p>}
                </div>
            </header>

            {restricted ? (
                <div className="pg-profile__locked">
                    <p className="pg-profile__locked-title">비공개 계정입니다</p>
                    <p className="pg-profile__locked-hint">
                        게시물을 보려면 팔로우 요청이 승인되어야 합니다.
                    </p>
                </div>
            ) : emptyMessage ? (
                <UIEmpty>{emptyMessage}</UIEmpty>
            ) : (
                <ul className="pg-profile__grid">
                    {posts.map((post) => {
                        const cover = post.media[0]
                        const variant = cover ? pickVariant(cover, 'SMALL') : null
                        return (
                            <li key={post.id} className="pg-profile__cell">
                                <button
                                    type="button"
                                    className="pg-profile__cell-button"
                                    onClick={() => onOpenPost(post.id)}
                                >
                                    {variant ? (
                                        <UIImage
                                            src={variant.url}
                                            width={variant.width}
                                            height={variant.height}
                                            alt={post.caption ?? '게시물'}
                                        />
                                    ) : (
                                        <span className="pg-profile__cell-placeholder" aria-label="처리 중" />
                                    )}
                                </button>
                            </li>
                        )
                    })}
                </ul>
            )}
        </div>
    )
}
