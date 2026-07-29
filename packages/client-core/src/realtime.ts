// WebSocket 토픽 + 프레임 타입.
//
// api/src/modules/websocket/websocket.topics.ts 미러. 서버가 역할로 토픽을 걸러내므로
// 클라이언트는 전부 구독을 요청하고, 거부된 목록을 응답으로 받는다 — 클라이언트가 역할을
// 판단해 구독 목록을 만들면 그 판단이 서버와 어긋날 수 있다.

export const WS_TOPICS = {
    NOTIFICATION: 'ws.notification',
    UNREAD_COUNT: 'ws.unread.count',
    /** 내 게시물의 미디어 처리 완료 — PENDING_MEDIA → PUBLISHED 전이를 즉시 반영한다. */
    POST_READY: 'ws.post.ready',
    ENGAGEMENT: 'ws.engagement',
    FOLLOW_REQUEST: 'ws.follow.request',
    SYSTEM_NOTICE: 'ws.system.notice',
    /** 운영 전용. 일반 사용자는 서버가 구독을 거부한다. */
    OPS_METRICS: 'ws.ops.metrics',
} as const

export type WsTopic = (typeof WS_TOPICS)[keyof typeof WS_TOPICS]

/** 일반 클라이언트가 구독을 시도하는 토픽. 운영 전용은 제외한다. */
export const CLIENT_SUBSCRIPTIONS: readonly WsTopic[] = [
    WS_TOPICS.NOTIFICATION,
    WS_TOPICS.UNREAD_COUNT,
    WS_TOPICS.POST_READY,
    WS_TOPICS.ENGAGEMENT,
    WS_TOPICS.FOLLOW_REQUEST,
    WS_TOPICS.SYSTEM_NOTICE,
]

/** 서버 → 클라이언트 프레임. */
export interface WsFrame<T = unknown> {
    topic: WsTopic
    payload: T
    ts: number
}

/** 클라이언트 → 서버 프레임. */
export interface WsCommand {
    action: 'subscribe' | 'unsubscribe' | 'ping'
    topics?: string[]
}

export interface PostReadyPayload {
    postId: string
}

export interface EngagementPayload {
    postId: string
    likeCount: number
    commentCount: number
}

/**
 * 재연결 백오프.
 *
 * 고정 간격이면 서버 재시작이 열린 탭 수만큼의 동시 재연결 폭풍이 된다. 지수 백오프에
 * 지터를 섞어 같은 순간에 몰리지 않게 한다.
 */
export function reconnectDelayMs(attempt: number, baseMs = 1000, maxMs = 30_000): number {
    const exponential = Math.min(baseMs * 2 ** attempt, maxMs)
    // 지터는 ±25%. 없으면 모든 클라이언트가 정확히 같은 시각에 재시도한다.
    const jitter = exponential * 0.25 * (Math.random() * 2 - 1)
    return Math.max(baseMs, Math.round(exponential + jitter))
}

/** 프레임이 우리가 아는 형태인지 확인한다. 알 수 없는 토픽은 무시해야 한다. */
export function isKnownFrame(value: unknown): value is WsFrame {
    if (typeof value !== 'object' || value === null) return false
    const frame = value as Partial<WsFrame>
    if (typeof frame.topic !== 'string') return false
    return (Object.values(WS_TOPICS) as string[]).includes(frame.topic)
}
