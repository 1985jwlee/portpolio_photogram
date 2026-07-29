// 쿼리 키 정본.
//
// 훅마다 인라인으로 적으면 같은 데이터에 두 개의 캐시 항목이 생기고, 서로를 무효화하지
// 못한다. 에러는 나지 않고 "뮤테이션 후 목록이 갱신되지 않는" 증상만 남는다.
//
// 계층을 명시적으로 만들어 상위 키 무효화가 하위까지 미치게 한다.

export const queryKeys = {
    feed: {
        all: ['feed'] as const,
        home: () => [...queryKeys.feed.all, 'home'] as const,
        explore: () => [...queryKeys.feed.all, 'explore'] as const,
    },
    posts: {
        all: ['posts'] as const,
        detail: (postId: string) => [...queryKeys.posts.all, 'detail', postId] as const,
        byAuthor: (username: string) => [...queryKeys.posts.all, 'byAuthor', username] as const,
        comments: (postId: string) => [...queryKeys.posts.all, 'comments', postId] as const,
    },
    profiles: {
        all: ['profiles'] as const,
        detail: (username: string) => [...queryKeys.profiles.all, 'detail', username] as const,
    },
    notifications: {
        all: ['notifications'] as const,
        list: () => [...queryKeys.notifications.all, 'list'] as const,
        unreadCount: () => [...queryKeys.notifications.all, 'unread'] as const,
    },
    session: {
        current: ['session', 'current'] as const,
    },
} as const

/**
 * 좋아요 후 무효화 대상.
 *
 * 한 곳에 모은다 — 호출부마다 나열하면 화면이 늘어날 때마다 누군가 하나를 빠뜨리고,
 * 그 화면만 옛 카운트를 보여준다.
 */
export function invalidationsForLike(postId: string): readonly (readonly string[])[] {
    return [
        queryKeys.posts.detail(postId),
        // 피드 목록에도 카운트가 실려 있다.
        queryKeys.feed.all,
    ]
}

/** 팔로우/언팔로우 후 무효화 대상. 프로필 카운트와 홈 타임라인이 함께 바뀐다. */
export function invalidationsForFollow(username: string): readonly (readonly string[])[] {
    return [
        queryKeys.profiles.detail(username),
        // 팬아웃은 비동기라 즉시 반영되지 않지만, 무효화해 두면 다음 포커스에서 최신을 받는다.
        queryKeys.feed.home(),
    ]
}

/** 게시물 작성/삭제 후 무효화 대상. */
export function invalidationsForPostMutation(username: string): readonly (readonly string[])[] {
    return [
        queryKeys.posts.byAuthor(username),
        queryKeys.profiles.detail(username),
        queryKeys.feed.home(),
    ]
}
