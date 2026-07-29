// Kafka 토픽 + Redis 키 정본. contracts/topics.json 미러.
//
// 드리프트는 CI 에서 `scripts/verify-contracts.sh` 가 잡는다. 호출부에 토픽 문자열을 직접
// 적지 않는다 — 접미사를 손으로 붙이는 순간 한 서비스가 두 환경에 걸치게 된다.

import { env } from './configs.ts'

export const BASE_TOPICS = {
    POST_CREATED: 'photogram.post.created',
    POST_DELETED: 'photogram.post.deleted',
    MEDIA_UPLOADED: 'photogram.media.uploaded',
    MEDIA_PROCESSED: 'photogram.media.processed',
    IMAGING_COMPLETED: 'photogram.imaging.completed',
    SOCIAL_FOLLOWED: 'photogram.social.followed',
    SOCIAL_UNFOLLOWED: 'photogram.social.unfollowed',
    ENGAGEMENT_LIKED: 'photogram.engagement.liked',
    ENGAGEMENT_COMMENTED: 'photogram.engagement.commented',
    NOTIFICATION_REQUESTED: 'photogram.notification.requested',
    POI_RESOLVED: 'photogram.poi.resolved',
} as const

export type TEventType = keyof typeof BASE_TOPICS

const SUFFIX = env.isProduction ? '' : '.dev'

/** 환경 접미사가 붙은 실제 토픽명. 발행/구독은 반드시 이쪽을 쓴다. */
export const TOPICS = Object.fromEntries(
    Object.entries(BASE_TOPICS).map(([key, value]) => [key, `${value}${SUFFIX}`]),
) as Record<TEventType, string>

export function stripSuffix(topic: string): string {
    return SUFFIX && topic.endsWith(SUFFIX) ? topic.slice(0, -SUFFIX.length) : topic
}

/** 역방향 조회: 환경 접미사가 붙은 토픽 → 이벤트 타입. 다중 토픽 컨슈머의 분기에 쓴다. */
export function eventTypeOf(topic: string): TEventType | undefined {
    const base = stripSuffix(topic)
    return (Object.keys(BASE_TOPICS) as TEventType[]).find((k) => BASE_TOPICS[k] === base)
}

// ------------------------------------------------------------------ Redis 키

const RK = env.isProduction ? 'photogram' : 'photogram.dev'

/** 키 빌더와 TTL 을 한 곳에 모은다. 두 곳에서 다르게 조합된 키는 에러 없이 캐시만 안 맞는다. */
export const RedisSchema = {
    refreshToken: (jti: string) => ({ key: `${RK}:refresh:${jti}`, ttl: 60 * 60 * 24 * 30 }),
    session: (userId: string, jti: string) => ({ key: `${RK}:session:${userId}:${jti}`, ttl: 60 * 60 * 8 }),
    sessionScan: (userId: string) => `${RK}:session:${userId}:*`,
    mfaChallenge: (jti: string) => ({ key: `${RK}:mfa:challenge:${jti}`, ttl: 300 }),
    mfaAttempts: (userId: string) => ({ key: `${RK}:mfa:attempts:${userId}`, ttl: 900 }),
    rateLimit: (scope: string, identity: string) => `${RK}:ratelimit:${scope}:${identity}`,
    timeline: (userId: string) => ({ key: `${RK}:timeline:${userId}`, ttl: 60 * 60 * 24 }),
    postCounters: (postId: string) => ({ key: `${RK}:counters:post:${postId}`, ttl: 60 * 60 }),
    unreadCount: (userId: string) => ({ key: `${RK}:unread:${userId}`, ttl: 60 * 60 * 24 * 7 }),
    /**
     * presign 발급 후 업로드 완료를 기다리는 미디어.
     *
     * 게시물 작성 시 이 값으로 소유자를 확인한다. 없으면 남이 발급받은 mediaId 를 자기
     * 게시물에 붙일 수 있고, 그러면 타인의 이미지가 내 글에 실린다.
     *
     * TTL 은 presign 만료보다 넉넉해야 한다 — 업로드가 만료 직전에 끝나면 통지가 그 뒤에 온다.
     */
    pendingMedia: (mediaId: string) => ({ key: `${RK}:media:pending:${mediaId}`, ttl: 60 * 60 }),

    /** notification-service 가 실시간 전달용으로 발행하는 Pub/Sub 채널. */
    realtimeChannel: (userId: string) => `${RK}:rt:user:${userId}`,
    realtimePattern: () => `${RK}:rt:user:*`,
} as const

/** 캐시된 타임라인의 최대 길이. 트림이 없으면 Redis 메모리가 "지금까지 쓰인 글 수" 를 따라간다. */
export const TIMELINE_MAX_LENGTH = 800
