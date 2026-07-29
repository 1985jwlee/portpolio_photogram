// 도메인 타입. api 의 응답 형태를 미러한다.
//
// 손으로 유지한다 — REST 응답은 protobuf 계약 밖이고, 생성기를 붙이려면 OpenAPI 문서를
// 신뢰 가능한 정본으로 만들어야 하는데 그 비용이 이 규모에서는 이득보다 크다.
// 대신 api 의 TypeBox 스키마와 이 파일이 같은 필드를 갖는지 계약 테스트로 확인한다.

export const USER_ROLES = ['USER', 'MODERATOR', 'ADMIN'] as const
export type UserRole = (typeof USER_ROLES)[number]

export const VISIBILITIES = ['PUBLIC', 'FOLLOWERS', 'PRIVATE'] as const
export type Visibility = (typeof VISIBILITIES)[number]

export const MEDIA_VARIANT_KINDS = ['THUMB', 'SMALL', 'MEDIUM', 'LARGE'] as const
export type MediaVariantKind = (typeof MEDIA_VARIANT_KINDS)[number]

export interface MediaVariant {
    kind: MediaVariantKind
    url: string
    width: number
    height: number
}

export interface PostAuthor {
    id: string
    username: string
    displayName: string
    avatarUrl: string | null
}

export interface PostMedia {
    mediaId: string
    position: number
    /** 처리 전이면 비어 있다. UI 는 이 경우 플레이스홀더를 그려야 한다. */
    variants: MediaVariant[]
}

export interface PostView {
    id: string
    author: PostAuthor
    caption: string | null
    location: string | null
    visibility: Visibility
    /** PENDING_MEDIA | PUBLISHED | FAILED | DELETED */
    status: string
    media: PostMedia[]
    likeCount: number
    commentCount: number
    /** 비로그인 요청에서는 항상 false. */
    likedByMe: boolean
    createdAt: string
}

export interface CommentView {
    id: string
    postId: string
    author: PostAuthor
    parentId: string | null
    body: string
    createdAt: string
}

export interface ProfileView {
    id: string
    username: string
    displayName: string
    bio: string | null
    avatarUrl: string | null
    isPrivate: boolean
    followerCount: number
    followingCount: number
    postCount: number
    relation: {
        following: boolean
        /** 비공개 계정에 요청을 보낸 상태. following 과 합치면 "팔로잉" 과 "요청됨" 을 구분할 수 없다. */
        requested: boolean
        followsYou: boolean
    }
    /** 비공개 계정 + 미팔로우면 false. 게시물 그리드 대신 안내를 그린다. */
    canViewPosts: boolean
    isSelf: boolean
}

/** 커서 페이지. offset 은 삽입이 잦은 피드에서 중복·누락을 만든다. */
export interface CursorPage<T> {
    items: T[]
    nextCursor: string | null
}

export interface NotificationView {
    id: string
    kind: 'FOLLOW' | 'FOLLOW_REQUEST' | 'LIKE' | 'COMMENT' | 'COMMENT_REPLY' | 'MENTION'
    actorId: string
    postId: string | null
    commentId: string | null
    preview: string
    /** "OO 외 N명" 의 N+1. 1 이면 집계되지 않은 단일 알림이다. */
    aggregateCount: number
    isRead: boolean
    createdAt: string
    /** 집계로 갱신된다. 목록 정렬 기준은 createdAt 이 아니라 이 값이다. */
    updatedAt: string
}

/**
 * 게시물 작성 상태.
 *
 * PENDING_MEDIA 가 별도로 있는 이유: 이미지 파생본 생성은 수 초가 걸린다. 작성 요청이
 * 그것을 기다리면 느리고, 기다리지 않고 완료로 두면 깨진 이미지가 노출된다.
 */
export function isPostReady(post: Pick<PostView, 'status' | 'media'>): boolean {
    return post.status === 'PUBLISHED' && post.media.every((m) => m.variants.length > 0)
}

/** 목록·상세에서 쓸 대표 이미지. 요청한 규격이 없으면 가장 가까운 것으로 떨어진다. */
export function pickVariant(media: PostMedia, preferred: MediaVariantKind): MediaVariant | null {
    if (media.variants.length === 0) return null

    const exact = media.variants.find((v) => v.kind === preferred)
    if (exact) return exact

    // 작은 원본은 큰 규격이 아예 생성되지 않는다(업스케일 금지). 폴백이 없으면
    // 그런 게시물의 이미지가 통째로 안 보인다.
    const order: MediaVariantKind[] = ['LARGE', 'MEDIUM', 'SMALL', 'THUMB']
    const startIndex = order.indexOf(preferred)
    for (const kind of order.slice(startIndex)) {
        const found = media.variants.find((v) => v.kind === kind)
        if (found) return found
    }
    return media.variants[0] ?? null
}
