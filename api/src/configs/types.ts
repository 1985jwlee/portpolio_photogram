// 내부 타입. 외부 응답 계약(dto/)과 구분되는, 계층 사이에서만 쓰이는 형태들.

import type { DBResultCodes } from '@/dto/dto.responsecode.ts'

/** 레포지토리 반환 규격. */
export interface DBResult<T> {
    code: DBResultCodes
    data?: T
}

/** 게시물 가시성. 도메인 인가 판정의 입력이다. */
export const VISIBILITY = ['PUBLIC', 'FOLLOWERS', 'PRIVATE'] as const
export type TVisibility = (typeof VISIBILITY)[number]

export const POST_STATUS = ['PENDING_MEDIA', 'PUBLISHED', 'FAILED', 'DELETED'] as const
export type TPostStatus = (typeof POST_STATUS)[number]

export const FOLLOW_STATUS = ['PENDING', 'ACCEPTED'] as const
export type TFollowStatus = (typeof FOLLOW_STATUS)[number]

/** 미디어 변형본 종류. media-service 가 생성하고 API 는 URL 만 비정규화해 들고 있다. */
export const MEDIA_VARIANT_KINDS = ['THUMB', 'SMALL', 'MEDIUM', 'LARGE'] as const
export type TMediaVariantKind = (typeof MEDIA_VARIANT_KINDS)[number]

export interface MediaVariant {
    kind: TMediaVariantKind
    url: string
    width: number
    height: number
}

/** 알림 종류. notification-service 와 문자열이 일치해야 한다 (contracts/events.md). */
export const NOTIFICATION_TYPES = ['FOLLOW', 'FOLLOW_REQUEST', 'LIKE', 'COMMENT', 'COMMENT_REPLY', 'MENTION'] as const
export type TNotificationType = (typeof NOTIFICATION_TYPES)[number]
