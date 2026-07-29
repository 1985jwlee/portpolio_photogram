// Drizzle 스키마 — Postgres `core` 스키마. API 서비스 단독 소유.
//
// 서비스 경계를 DB 스키마 단위로 강제한다: media-service 는 `media`, feed-service 는 `feed`,
// notification-service 는 `notify` 를 소유한다. 서로의 테이블을 읽지 않고 Kafka 로만 대화하므로
// 스키마 간 FK 는 의도적으로 없다 (docs/adr/0001).

import {
    pgSchema, uuid, text, varchar, integer, boolean, timestamp,
    index, uniqueIndex, primaryKey, jsonb,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { MediaVariant } from '@/configs/types.ts'

export const core = pgSchema('core')

export const roleEnum = core.enum('user_role', ['USER', 'MODERATOR', 'ADMIN'])
/**
 * 계정 상태.
 *
 * SUSPENDED 가 없으면 ops-console 의 정지 조치가 감사 행만 남기고 아무 효과가 없다.
 * 삭제(deletedAt)와 구분되어야 한다 — 정지는 되돌릴 수 있고 데이터가 남는다.
 */
export const userStatusEnum = core.enum('user_status', ['ACTIVE', 'SUSPENDED', 'DELETED'])
export const visibilityEnum = core.enum('visibility', ['PUBLIC', 'FOLLOWERS', 'PRIVATE'])
export const postStatusEnum = core.enum('post_status', ['PENDING_MEDIA', 'PUBLISHED', 'FAILED', 'DELETED'])
export const followStatusEnum = core.enum('follow_status', ['PENDING', 'ACCEPTED'])
export const outboxStatusEnum = core.enum('outbox_status', ['PENDING', 'SENT', 'FAILED'])

// ---------------------------------------------------------------------- user

export const userData = core.table('user_data', {
    id: uuid('id').primaryKey(),
    username: varchar('username', { length: 30 }).notNull(),
    email: varchar('email', { length: 254 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    displayName: varchar('display_name', { length: 60 }).notNull(),
    bio: varchar('bio', { length: 300 }),
    avatarUrl: text('avatar_url'),
    role: roleEnum('role').notNull().default('USER'),
    status: userStatusEnum('status').notNull().default('ACTIVE'),
    isPrivate: boolean('is_private').notNull().default(false),

    // MFA. mfaRegistered 가 true 면 로그인 2단계가 강제된다. 재발급 시 현재 TOTP 재인증을
    // 요구하는 근거이기도 하다 — 이 플래그 없이 secret 만 보면 "등록 중" 과 "등록 완료" 를
    // 구분할 수 없다.
    mfaSecret: text('mfa_secret'),
    mfaRegistered: boolean('mfa_registered').notNull().default(false),

    // 비정규화 카운터. 프로필 조회마다 follows 를 세면 순차 스캔이 된다.
    followerCount: integer('follower_count').notNull().default(0),
    followingCount: integer('following_count').notNull().default(0),
    postCount: integer('post_count').notNull().default(0),
    /** 임계 팔로워를 넘은 계정. write 팬아웃 제외 대상 (ADR-0002). */
    isHighFanout: boolean('is_high_fanout').notNull().default(false),

    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => [
    // 대소문자 무시 유일성. 평범한 unique 인덱스는 "Alice" 와 "alice" 를 별개 계정으로 허용한다.
    uniqueIndex('user_username_lower_uq').on(sql`lower(${t.username})`),
    uniqueIndex('user_email_lower_uq').on(sql`lower(${t.email})`),
])

// -------------------------------------------------------------------- follow

export const followData = core.table('follow_data', {
    followerId: uuid('follower_id').notNull().references(() => userData.id, { onDelete: 'cascade' }),
    followeeId: uuid('followee_id').notNull().references(() => userData.id, { onDelete: 'cascade' }),
    status: followStatusEnum('status').notNull().default('ACCEPTED'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
    // 복합 PK 자체가 중복 팔로우 방지 장치다. 애플리케이션에서 read-then-write 로 검사하면
    // 두 요청이 동시에 통과하는 창이 남는다.
    primaryKey({ columns: [t.followerId, t.followeeId] }),
    // "이 사용자를 팔로우하는 사람들" — 팬아웃 질의. 없으면 게시마다 전체 스캔.
    index('follow_followee_idx').on(t.followeeId, t.status),
    index('follow_follower_idx').on(t.followerId, t.status),
])

// ---------------------------------------------------------------------- post

export const postData = core.table('post_data', {
    id: uuid('id').primaryKey(),
    authorId: uuid('author_id').notNull().references(() => userData.id, { onDelete: 'cascade' }),
    caption: varchar('caption', { length: 2200 }),
    location: varchar('location', { length: 120 }),
    visibility: visibilityEnum('visibility').notNull().default('PUBLIC'),
    // 이미지 처리 전에도 글은 존재한다. 이 상태가 없으면 작성자가 깨진 게시물을 보거나,
    // 쓰기 요청이 수 초짜리 이미지 작업을 기다려야 한다.
    status: postStatusEnum('status').notNull().default('PENDING_MEDIA'),
    mediaCount: integer('media_count').notNull().default(0),
    readyMediaCount: integer('ready_media_count').notNull().default(0),
    likeCount: integer('like_count').notNull().default(0),
    commentCount: integer('comment_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => [
    // 프로필 그리드. 부분 인덱스라 삭제된 행이 인덱스에 아예 들어가지 않는다.
    index('post_author_created_idx').on(t.authorId, t.createdAt.desc()).where(sql`${t.deletedAt} is null`),
    index('post_created_idx').on(t.createdAt.desc())
        .where(sql`${t.deletedAt} is null and ${t.status} = 'PUBLISHED'`),
])

/**
 * 게시물에 붙은 미디어.
 *
 * mediaId 는 media-service 소유 행을 가리키며 FK 를 걸지 않는다 — 서로 다른 서비스가 소유한
 * 다른 스키마라 FK 를 걸면 배포·마이그레이션 순서가 묶인다. 정합성은 이벤트 흐름으로 맞춘다.
 */
export const postMediaData = core.table('post_media_data', {
    postId: uuid('post_id').notNull().references(() => postData.id, { onDelete: 'cascade' }),
    mediaId: uuid('media_id').notNull(),
    position: integer('position').notNull(),
    status: varchar('status', { length: 16 }).notNull().default('PENDING'),
    /** MEDIA_PROCESSED 로부터 비정규화. 피드 렌더에 추가 호출이 필요 없게 한다. */
    variants: jsonb('variants').$type<MediaVariant[]>(),
}, (t) => [
    primaryKey({ columns: [t.postId, t.position] }),
    uniqueIndex('post_media_media_uq').on(t.mediaId),
])

// ------------------------------------------------------------- like, comment

export const likeData = core.table('like_data', {
    postId: uuid('post_id').notNull().references(() => postData.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => userData.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
    // 더블탭 중복을 DB 가 막는다.
    primaryKey({ columns: [t.postId, t.userId] }),
    index('like_user_idx').on(t.userId, t.createdAt.desc()),
])

export const commentData = core.table('comment_data', {
    id: uuid('id').primaryKey(),
    postId: uuid('post_id').notNull().references(() => postData.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').notNull().references(() => userData.id, { onDelete: 'cascade' }),
    // 1단계 대댓글까지만. 임의 깊이는 재귀 조회와 깊이 40 렌더 전략을 요구하는데 실제 SNS UI 는
    // 그렇게 보여주지 않는다.
    parentId: uuid('parent_id'),
    body: varchar('body', { length: 1000 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => [
    index('comment_post_created_idx').on(t.postId, t.createdAt.desc()).where(sql`${t.deletedAt} is null`),
    index('comment_parent_idx').on(t.parentId).where(sql`${t.parentId} is not null`),
])

// -------------------------------------------------------------------- outbox

/**
 * 트랜잭셔널 아웃박스.
 *
 * 이벤트 행을 도메인 쓰기와 같은 트랜잭션에 넣고, 릴레이가 이후에 발행한다. 인라인 발행은
 * 두 가지 답 없는 실패를 갖는다 — 커밋 후 브로커 장애면 이벤트가 사라지고, 발행 후 커밋 실패면
 * 존재하지 않는 게시물을 announce 한다.
 */
export const outboxData = core.table('outbox_data', {
    id: uuid('id').primaryKey(),
    topic: varchar('topic', { length: 128 }).notNull(),
    partitionKey: varchar('partition_key', { length: 64 }),
    payload: jsonb('payload').notNull(),
    status: outboxStatusEnum('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
}, (t) => [
    // 릴레이의 유일한 질의. 부분 인덱스라 SENT 누적분이 비용을 만들지 않는다.
    index('outbox_pending_idx').on(t.createdAt).where(sql`${t.status} = 'PENDING'`),
])

/** 컨슈머측 중복 제거. Kafka 는 at-least-once 이고 리밸런스마다 재전달이 발생한다. */
export const processedEventData = core.table('processed_event_data', {
    eventId: uuid('event_id').primaryKey(),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('processed_event_at_idx').on(t.processedAt)])

export type TUserRow = typeof userData.$inferSelect
export type TPostRow = typeof postData.$inferSelect
export type TPostMediaRow = typeof postMediaData.$inferSelect
export type TCommentRow = typeof commentData.$inferSelect
export type TOutboxRow = typeof outboxData.$inferSelect
