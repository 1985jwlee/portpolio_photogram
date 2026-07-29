// WebSocket 토픽 + 역할 게이팅.
//
// 실시간 데이터의 인가 판정이 여기 한 곳에 모인다. emit 지점마다 역할을 검사하는 방식은
// 감사가 불가능하고, 새 emit 이 추가될 때마다 빠뜨릴 자리가 하나씩 늘어난다.

import type { TUserRole } from '@/dto/dto.common.ts'

export const BASE_WS_TOPICS = {
    /** 내 알림 (좋아요·댓글·팔로우). */
    NOTIFICATION: 'ws.notification',
    /** 미읽음 배지 카운트. */
    UNREAD_COUNT: 'ws.unread.count',
    /** 내 게시물의 미디어 처리 완료 — PENDING_MEDIA → PUBLISHED 전이를 즉시 반영한다. */
    POST_READY: 'ws.post.ready',
    /** 실시간 좋아요/댓글 카운터. */
    ENGAGEMENT: 'ws.engagement',
    /** 팔로우 요청 (비공개 계정). */
    FOLLOW_REQUEST: 'ws.follow.request',
    /** 운영 공지 — ops-console 이 발행한다. */
    SYSTEM_NOTICE: 'ws.system.notice',
    /** 운영 지표 스트림. ops-console 전용. */
    OPS_METRICS: 'ws.ops.metrics',
} as const

export type TWsTopic = (typeof BASE_WS_TOPICS)[keyof typeof BASE_WS_TOPICS]

/**
 * 토픽별 허용 역할.
 *
 * 빈 배열 = 인증된 사용자 전부. 비어 있지 않으면 허용 목록이다.
 * 목록에 없는 토픽은 **거부**가 기본값이다 — 새 토픽을 추가하면서 이 표를 잊으면 전달되지
 * 않을 뿐이지만, 반대로 기본 허용이면 잊는 순간 조용히 새어 나간다.
 */
export const TOPIC_ROLE_MAP: Record<TWsTopic, readonly TUserRole[]> = {
    [BASE_WS_TOPICS.NOTIFICATION]: [],
    [BASE_WS_TOPICS.UNREAD_COUNT]: [],
    [BASE_WS_TOPICS.POST_READY]: [],
    [BASE_WS_TOPICS.ENGAGEMENT]: [],
    [BASE_WS_TOPICS.FOLLOW_REQUEST]: [],
    [BASE_WS_TOPICS.SYSTEM_NOTICE]: [],
    [BASE_WS_TOPICS.OPS_METRICS]: ['MODERATOR', 'ADMIN'],
}

export function isTopicVisibleToRole(topic: string, role: TUserRole | undefined): boolean {
    const allowed = TOPIC_ROLE_MAP[topic as TWsTopic]
    if (allowed === undefined) return false      // 미등록 토픽은 거부
    if (allowed.length === 0) return true
    return role !== undefined && allowed.includes(role)
}

export const ALL_WS_TOPICS = Object.values(BASE_WS_TOPICS)
