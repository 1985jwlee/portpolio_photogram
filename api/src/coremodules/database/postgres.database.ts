// Postgres 연결 + 레포지토리 정의.
//
// 모든 레포지토리를 도메인 폴더가 아니라 이 파일에 모은다. 서비스가 건드릴 수 있는 테이블 집합이
// 한 파일에서 보이므로 "컨트롤러는 DB 를 직접 호출하지 않는다" 같은 계층 규칙이 감사 가능해진다.

import { singleton, inject } from 'tsyringe'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { and, eq, or, sql, desc, lt, inArray, isNull } from 'drizzle-orm'
import { env } from '@/configs/configs.ts'
import * as schema from '@/configs/pgschema/schema.ts'
import { DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { DBResult } from '@/configs/types.ts'
import { consoleLogError } from '@/coremodules/helper.coremodule.ts'

@singleton()
export class PostgresConnect {
    readonly db: PostgresJsDatabase<typeof schema>
    private readonly client: postgres.Sql

    constructor() {
        this.client = postgres(env.postgres.url, {
            max: env.postgres.poolMax,
            idle_timeout: 30,
            connect_timeout: 10,
            // PgBouncer 트랜잭션 모드에서는 문장마다 다른 백엔드가 배정되는데 prepared statement 는
            // 특정 백엔드에 묶인다. 풀러를 앞에 둘 수 있도록 비활성화한다.
            prepare: false,
            onnotice: () => {},
        })
        this.db = drizzle(this.client, { schema })
    }

    async transaction<T>(fn: (tx: PostgresJsDatabase<typeof schema>) => Promise<T>): Promise<T> {
        return this.db.transaction(fn as never) as Promise<T>
    }

    async ping(): Promise<boolean> {
        try { await this.client`select 1`; return true } catch { return false }
    }

    async close(): Promise<void> { await this.client.end({ timeout: 5 }) }
}

/** 레포지토리 공통 기반. 반환 규격과 에러 처리를 한 곳에 둔다. */
export abstract class PostgresBaseRepository {
    protected constructor(
        protected readonly conn: PostgresConnect,
        protected readonly label: string,
    ) {}

    protected get db() { return this.conn.db }

    protected failure(op: string, error: unknown): DBResult<never> {
        consoleLogError(`${this.label}.${op}`, error)
        return { code: DBResultCodes.FAILURE }
    }

    protected many<T>(rows: T[]): DBResult<T[]> {
        return rows.length === 0
            ? { code: DBResultCodes.EMPTY, data: [] }
            : { code: DBResultCodes.SUCCESS, data: rows }
    }

    protected one<T>(rows: T[]): DBResult<T> {
        const first = rows[0]
        return first === undefined ? { code: DBResultCodes.NOT_FOUND } : { code: DBResultCodes.SUCCESS, data: first }
    }

    /** Postgres 23505 = unique_violation. 메시지 문자열 매칭은 로케일에 따라 깨진다. */
    protected isDuplicate(error: unknown): boolean {
        return typeof error === 'object' && error !== null && 'code' in error &&
            (error as { code?: string }).code === '23505'
    }

    /**
     * 위반한 유일 제약의 이름. 23505 가 아니면 null.
     *
     * 제약명으로 판별한다 — 드라이버가 어떤 컬럼이었는지는 알려주지 않고, 메시지 파싱은
     * 서버 로케일에 따라 깨진다.
     */
    protected duplicateConstraint(error: unknown): string | null {
        if (!this.isDuplicate(error)) return null
        const name = (error as { constraint_name?: string }).constraint_name
        return name ?? null
    }
}

// ---------------------------------------------------------------------- user

/** 가입 충돌 시 어느 필드였는지. 제약을 모르면 undefined — 호출측이 뭉뚱그려 처리한다. */
export type UserConflictField = 'username' | 'email'
export type UserCreateResult = DBResult<schema.TUserRow> & { conflict?: UserConflictField }

/** 스키마의 유일 인덱스명 ↔ 사용자에게 보여줄 필드. 인덱스명을 바꾸면 여기도 바꾼다. */
const CONFLICT_BY_CONSTRAINT: Record<string, UserConflictField | undefined> = {
    user_username_lower_uq: 'username',
    user_email_lower_uq: 'email',
}

@singleton()
export class UserRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'UserRepository') }

    async readById(id: string): Promise<DBResult<schema.TUserRow>> {
        try {
            const rows = await this.db.select().from(schema.userData)
                .where(and(eq(schema.userData.id, id), isNull(schema.userData.deletedAt))).limit(1)
            return this.one(rows)
        } catch (e) { return this.failure('readById', e) }
    }

    /**
     * 로그인용. 이메일 또는 사용자명 한쪽으로 로그인할 수 있게 한다.
     *
     * 정지 계정도 조회된다 — 여기서 걸러내면 "정지됨" 과 "비밀번호 틀림" 을 구분해
     * 알려줄 수 없고, 서비스는 그 둘을 다르게 안내해야 한다. 판정은 AuthService 가 한다.
     */
    async readByIdentity(identity: string): Promise<DBResult<schema.TUserRow>> {
        try {
            const lowered = identity.toLowerCase()
            const rows = await this.db.select().from(schema.userData)
                .where(and(
                    or(sql`lower(${schema.userData.email}) = ${lowered}`, sql`lower(${schema.userData.username}) = ${lowered}`),
                    isNull(schema.userData.deletedAt),
                )).limit(1)
            return this.one(rows)
        } catch (e) { return this.failure('readByIdentity', e) }
    }

    async readByUsername(username: string): Promise<DBResult<schema.TUserRow>> {
        try {
            const rows = await this.db.select().from(schema.userData)
                .where(and(sql`lower(${schema.userData.username}) = ${username.toLowerCase()}`, isNull(schema.userData.deletedAt)))
                .limit(1)
            return this.one(rows)
        } catch (e) { return this.failure('readByUsername', e) }
    }

    async create(row: typeof schema.userData.$inferInsert): Promise<UserCreateResult> {
        try {
            const inserted = await this.db.insert(schema.userData).values(row).returning()
            return this.one(inserted)
        } catch (e) {
            const constraint = this.duplicateConstraint(e)
            if (constraint !== null) {
                return { code: DBResultCodes.DUPLICATE, conflict: CONFLICT_BY_CONSTRAINT[constraint] }
            }
            return this.failure('create', e)
        }
    }

    async updateById(id: string, patch: Partial<typeof schema.userData.$inferInsert>): Promise<DBResult<schema.TUserRow>> {
        try {
            const rows = await this.db.update(schema.userData).set(patch).where(eq(schema.userData.id, id)).returning()
            return this.one(rows)
        } catch (e) { return this.failure('updateById', e) }
    }

    async touchLastLogin(id: string): Promise<void> {
        try {
            await this.db.update(schema.userData).set({ lastLoginAt: new Date() }).where(eq(schema.userData.id, id))
        } catch (e) { consoleLogError('UserRepository.touchLastLogin', e) }
    }

    async bumpCounter(id: string, field: 'followerCount' | 'followingCount' | 'postCount', delta: number): Promise<void> {
        try {
            const column = schema.userData[field]
            // GREATEST 로 하한을 건다. 이벤트 재처리나 경합으로 감소가 한 번 더 들어와도 음수
            // 카운터가 화면에 노출되지 않는다.
            await this.db.update(schema.userData)
                .set({ [field]: sql`greatest(0, ${column} + ${delta})` })
                .where(eq(schema.userData.id, id))
        } catch (e) { consoleLogError('UserRepository.bumpCounter', e) }
    }
}

// -------------------------------------------------------------------- follow

@singleton()
export class FollowRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'FollowRepository') }

    async read(followerId: string, followeeId: string): Promise<DBResult<typeof schema.followData.$inferSelect>> {
        try {
            const rows = await this.db.select().from(schema.followData)
                .where(and(eq(schema.followData.followerId, followerId), eq(schema.followData.followeeId, followeeId)))
                .limit(1)
            return this.one(rows)
        } catch (e) { return this.failure('read', e) }
    }

    async create(followerId: string, followeeId: string, status: 'PENDING' | 'ACCEPTED'): Promise<DBResult<{ created: boolean }>> {
        try {
            const inserted = await this.db.insert(schema.followData)
                .values({ followerId, followeeId, status })
                .onConflictDoNothing()
                .returning()
            // onConflictDoNothing 이 0행을 돌려주면 이미 존재하는 관계다. 별도 SELECT 없이
            // 멱등하게 처리된다.
            return { code: DBResultCodes.SUCCESS, data: { created: inserted.length > 0 } }
        } catch (e) { return this.failure('create', e) }
    }

    async remove(followerId: string, followeeId: string): Promise<DBResult<{ removed: boolean }>> {
        try {
            const deleted = await this.db.delete(schema.followData)
                .where(and(eq(schema.followData.followerId, followerId), eq(schema.followData.followeeId, followeeId)))
                .returning()
            return { code: DBResultCodes.SUCCESS, data: { removed: deleted.length > 0 } }
        } catch (e) { return this.failure('remove', e) }
    }

    /** 팬아웃 대상 조회. 커서 기반이라 팔로워가 많아도 메모리에 한꺼번에 올리지 않는다. */
    async readFollowerIds(followeeId: string, afterId: string | null, limit: number): Promise<DBResult<string[]>> {
        try {
            const predicates = [eq(schema.followData.followeeId, followeeId), eq(schema.followData.status, 'ACCEPTED')]
            if (afterId) predicates.push(sql`${schema.followData.followerId} > ${afterId}`)
            const rows = await this.db.select({ id: schema.followData.followerId }).from(schema.followData)
                .where(and(...predicates))
                .orderBy(schema.followData.followerId)
                .limit(limit)
            return this.many(rows.map((r) => r.id))
        } catch (e) { return this.failure('readFollowerIds', e) }
    }

    /** 팔로잉 목록 — read 팬아웃(고팔로워 계정 pull) 경로에서 사용. */
    async readFolloweeIds(followerId: string): Promise<DBResult<string[]>> {
        try {
            const rows = await this.db.select({ id: schema.followData.followeeId }).from(schema.followData)
                .where(and(eq(schema.followData.followerId, followerId), eq(schema.followData.status, 'ACCEPTED')))
            return this.many(rows.map((r) => r.id))
        } catch (e) { return this.failure('readFolloweeIds', e) }
    }
}

// ---------------------------------------------------------------------- post

@singleton()
export class PostRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'PostRepository') }

    async readById(id: string): Promise<DBResult<schema.TPostRow>> {
        try {
            const rows = await this.db.select().from(schema.postData)
                .where(and(eq(schema.postData.id, id), isNull(schema.postData.deletedAt))).limit(1)
            return this.one(rows)
        } catch (e) { return this.failure('readById', e) }
    }

    async readByIds(ids: string[]): Promise<DBResult<schema.TPostRow[]>> {
        if (ids.length === 0) return { code: DBResultCodes.EMPTY, data: [] }
        try {
            const rows = await this.db.select().from(schema.postData)
                .where(and(inArray(schema.postData.id, ids), isNull(schema.postData.deletedAt)))
            return this.many(rows)
        } catch (e) { return this.failure('readByIds', e) }
    }

    async readByAuthor(authorId: string, cursor: { createdAt: Date; id: string } | null, limit: number): Promise<DBResult<schema.TPostRow[]>> {
        try {
            const predicates = [eq(schema.postData.authorId, authorId), isNull(schema.postData.deletedAt)]
            // (createdAt, id) 복합 커서. createdAt 만으로 자르면 같은 밀리초에 생성된 글이
            // 페이지 경계에서 중복되거나 누락된다.
            if (cursor) {
                predicates.push(or(
                    lt(schema.postData.createdAt, cursor.createdAt),
                    and(eq(schema.postData.createdAt, cursor.createdAt), lt(schema.postData.id, cursor.id)),
                )!)
            }
            const rows = await this.db.select().from(schema.postData)
                .where(and(...predicates))
                .orderBy(desc(schema.postData.createdAt), desc(schema.postData.id))
                .limit(limit)
            return this.many(rows)
        } catch (e) { return this.failure('readByAuthor', e) }
    }

    /**
     * 전역 공개 피드 (탐색 탭).
     *
     * `post_created_idx` 부분 인덱스(deleted_at is null AND status='PUBLISHED')를 그대로 탄다.
     * WHERE 절이 인덱스의 술어와 일치해야 부분 인덱스가 선택되므로, 조건을 임의로 바꾸면
     * 조용히 전체 스캔으로 떨어진다.
     */
    async readPublicFeed(cursor: { createdAt: Date; id: string } | null, limit: number): Promise<DBResult<schema.TPostRow[]>> {
        try {
            const predicates = [
                isNull(schema.postData.deletedAt),
                eq(schema.postData.status, 'PUBLISHED'),
                eq(schema.postData.visibility, 'PUBLIC'),
            ]
            if (cursor) {
                predicates.push(or(
                    lt(schema.postData.createdAt, cursor.createdAt),
                    and(eq(schema.postData.createdAt, cursor.createdAt), lt(schema.postData.id, cursor.id)),
                )!)
            }
            const rows = await this.db.select().from(schema.postData)
                .where(and(...predicates))
                .orderBy(desc(schema.postData.createdAt), desc(schema.postData.id))
                .limit(limit)
            return this.many(rows)
        } catch (e) { return this.failure('readPublicFeed', e) }
    }

    async softDelete(id: string, authorId: string): Promise<DBResult<{ deleted: boolean }>> {
        try {
            const rows = await this.db.update(schema.postData)
                .set({ deletedAt: new Date(), status: 'DELETED' })
                .where(and(eq(schema.postData.id, id), eq(schema.postData.authorId, authorId), isNull(schema.postData.deletedAt)))
                .returning()
            // authorId 를 WHERE 에 포함해 소유권 검사를 질의 안에서 끝낸다. 조회 후 비교하는
            // 방식은 그 사이에 소유자가 바뀌는 경합을 남긴다.
            return { code: DBResultCodes.SUCCESS, data: { deleted: rows.length > 0 } }
        } catch (e) { return this.failure('softDelete', e) }
    }

    async bumpCounter(id: string, field: 'likeCount' | 'commentCount', delta: number): Promise<void> {
        try {
            const column = schema.postData[field]
            await this.db.update(schema.postData)
                .set({ [field]: sql`greatest(0, ${column} + ${delta})` })
                .where(eq(schema.postData.id, id))
        } catch (e) { consoleLogError('PostRepository.bumpCounter', e) }
    }
}

@singleton()
export class PostMediaRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'PostMediaRepository') }

    async readByPostIds(postIds: string[]): Promise<DBResult<schema.TPostMediaRow[]>> {
        if (postIds.length === 0) return { code: DBResultCodes.EMPTY, data: [] }
        try {
            const rows = await this.db.select().from(schema.postMediaData)
                .where(inArray(schema.postMediaData.postId, postIds))
                .orderBy(schema.postMediaData.position)
            return this.many(rows)
        } catch (e) { return this.failure('readByPostIds', e) }
    }

    /**
     * MEDIA_PROCESSED 반영. 변형본 URL 을 비정규화하고 게시물의 준비 카운트를 올린다.
     *
     * 두 갱신이 한 트랜잭션에 있어야 한다 — 미디어만 READY 가 되고 카운트가 밀리면 게시물이
     * 영원히 PENDING_MEDIA 에 머문다.
     */
    async markReady(mediaId: string, variants: schema.TPostMediaRow['variants']): Promise<DBResult<{ postId: string; allReady: boolean }>> {
        try {
            return await this.conn.transaction(async (tx) => {
                const updated = await tx.update(schema.postMediaData)
                    .set({ status: 'READY', variants })
                    .where(eq(schema.postMediaData.mediaId, mediaId))
                    .returning({ postId: schema.postMediaData.postId })

                const postId = updated[0]?.postId
                if (!postId) return { code: DBResultCodes.NOT_FOUND }

                const post = await tx.update(schema.postData)
                    .set({ readyMediaCount: sql`${schema.postData.readyMediaCount} + 1` })
                    .where(eq(schema.postData.id, postId))
                    .returning({ ready: schema.postData.readyMediaCount, total: schema.postData.mediaCount })

                const row = post[0]
                const allReady = row !== undefined && row.ready >= row.total
                if (allReady) {
                    await tx.update(schema.postData).set({ status: 'PUBLISHED' }).where(eq(schema.postData.id, postId))
                }
                return { code: DBResultCodes.SUCCESS, data: { postId, allReady } }
            })
        } catch (e) { return this.failure('markReady', e) }
    }
}

// ------------------------------------------------------------- like, comment

@singleton()
export class LikeRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'LikeRepository') }

    /** 멱등. 이미 눌린 좋아요면 created=false 로 조용히 통과한다. */
    async create(postId: string, userId: string): Promise<DBResult<{ created: boolean }>> {
        try {
            const rows = await this.db.insert(schema.likeData)
                .values({ postId, userId }).onConflictDoNothing().returning()
            return { code: DBResultCodes.SUCCESS, data: { created: rows.length > 0 } }
        } catch (e) { return this.failure('create', e) }
    }

    async remove(postId: string, userId: string): Promise<DBResult<{ removed: boolean }>> {
        try {
            const rows = await this.db.delete(schema.likeData)
                .where(and(eq(schema.likeData.postId, postId), eq(schema.likeData.userId, userId))).returning()
            return { code: DBResultCodes.SUCCESS, data: { removed: rows.length > 0 } }
        } catch (e) { return this.failure('remove', e) }
    }

    /** 피드 렌더용 — 내가 좋아요 누른 글 집합. 게시물마다 개별 질의하면 N+1 이 된다. */
    async readLikedPostIds(userId: string, postIds: string[]): Promise<DBResult<string[]>> {
        if (postIds.length === 0) return { code: DBResultCodes.EMPTY, data: [] }
        try {
            const rows = await this.db.select({ postId: schema.likeData.postId }).from(schema.likeData)
                .where(and(eq(schema.likeData.userId, userId), inArray(schema.likeData.postId, postIds)))
            return this.many(rows.map((r) => r.postId))
        } catch (e) { return this.failure('readLikedPostIds', e) }
    }
}

@singleton()
export class CommentRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'CommentRepository') }

    async create(row: typeof schema.commentData.$inferInsert): Promise<DBResult<schema.TCommentRow>> {
        try {
            const rows = await this.db.insert(schema.commentData).values(row).returning()
            return this.one(rows)
        } catch (e) { return this.failure('create', e) }
    }

    async readById(id: string): Promise<DBResult<schema.TCommentRow>> {
        try {
            const rows = await this.db.select().from(schema.commentData)
                .where(and(eq(schema.commentData.id, id), isNull(schema.commentData.deletedAt))).limit(1)
            return this.one(rows)
        } catch (e) { return this.failure('readById', e) }
    }

    async readByPost(postId: string, cursor: { createdAt: Date; id: string } | null, limit: number): Promise<DBResult<schema.TCommentRow[]>> {
        try {
            const predicates = [
                eq(schema.commentData.postId, postId),
                isNull(schema.commentData.deletedAt),
                isNull(schema.commentData.parentId),
            ]
            if (cursor) {
                predicates.push(or(
                    lt(schema.commentData.createdAt, cursor.createdAt),
                    and(eq(schema.commentData.createdAt, cursor.createdAt), lt(schema.commentData.id, cursor.id)),
                )!)
            }
            const rows = await this.db.select().from(schema.commentData)
                .where(and(...predicates))
                .orderBy(desc(schema.commentData.createdAt), desc(schema.commentData.id))
                .limit(limit)
            return this.many(rows)
        } catch (e) { return this.failure('readByPost', e) }
    }

    async softDelete(id: string, authorId: string): Promise<DBResult<{ deleted: boolean; postId: string | null }>> {
        try {
            const rows = await this.db.update(schema.commentData)
                .set({ deletedAt: new Date() })
                .where(and(eq(schema.commentData.id, id), eq(schema.commentData.authorId, authorId), isNull(schema.commentData.deletedAt)))
                .returning({ postId: schema.commentData.postId })
            return { code: DBResultCodes.SUCCESS, data: { deleted: rows.length > 0, postId: rows[0]?.postId ?? null } }
        } catch (e) { return this.failure('softDelete', e) }
    }
}

// -------------------------------------------------------- outbox, dedupe

@singleton()
export class OutboxRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'OutboxRepository') }

    /** 호출자의 트랜잭션 안에서 append 한다. 롤백된 쓰기의 이벤트가 살아남지 못하게 하는 핵심. */
    async append(tx: PostgresJsDatabase<typeof schema>, row: typeof schema.outboxData.$inferInsert): Promise<void> {
        await tx.insert(schema.outboxData).values(row)
    }

    /**
     * 릴레이가 배치를 집어간다.
     *
     * FOR UPDATE SKIP LOCKED 로 여러 API 인스턴스가 동시에 릴레이를 돌려도 같은 행을 두 번
     * 발행하지 않는다. 잠금 없이 SELECT 하면 인스턴스 수만큼 중복 발행된다.
     */
    async claimPending(limit: number): Promise<DBResult<schema.TOutboxRow[]>> {
        try {
            const rows = await this.db.execute<schema.TOutboxRow>(sql`
                select * from core.outbox_data
                where status = 'PENDING'
                order by created_at
                limit ${limit}
                for update skip locked
            `)
            return this.many([...rows] as schema.TOutboxRow[])
        } catch (e) { return this.failure('claimPending', e) }
    }

    async markSent(id: string): Promise<void> {
        try {
            await this.db.update(schema.outboxData)
                .set({ status: 'SENT', sentAt: new Date() })
                .where(eq(schema.outboxData.id, id))
        } catch (e) { consoleLogError('OutboxRepository.markSent', e) }
    }

    async markAttemptFailed(id: string, reason: string, maxAttempts: number): Promise<void> {
        try {
            // 시도 예산을 다 쓴 뒤에만 FAILED 로 전이한다. 일시적 브로커 장애가 멀쩡한 메시지를
            // 영구히 세워두면 안 된다.
            await this.db.update(schema.outboxData).set({
                attempts: sql`${schema.outboxData.attempts} + 1`,
                lastError: reason.slice(0, 1000),
                status: sql`case when ${schema.outboxData.attempts} + 1 >= ${maxAttempts} then 'FAILED'::core.outbox_status else 'PENDING'::core.outbox_status end`,
            }).where(eq(schema.outboxData.id, id))
        } catch (e) { consoleLogError('OutboxRepository.markAttemptFailed', e) }
    }
}

@singleton()
export class ProcessedEventRepository extends PostgresBaseRepository {
    constructor(@inject(PostgresConnect) conn: PostgresConnect) { super(conn, 'ProcessedEventRepository') }

    /**
     * 이벤트 중복 처리 방지.
     *
     * INSERT 성공 여부가 곧 "처음 보는 이벤트인가" 의 답이다. SELECT 후 INSERT 는 리밸런스로
     * 동시에 두 컨슈머가 같은 이벤트를 잡았을 때 둘 다 통과한다.
     */
    async claim(eventId: string, eventType: string): Promise<boolean> {
        try {
            const rows = await this.db.insert(schema.processedEventData)
                .values({ eventId, eventType }).onConflictDoNothing().returning()
            return rows.length > 0
        } catch (e) {
            consoleLogError('ProcessedEventRepository.claim', e)
            // 판단 불가 시 "처리하지 않음" 을 택한다. 중복 알림보다 누락이 낫다고 볼 수도 있지만,
            // 여기서는 재시도로 복구 가능하므로 false 가 안전한 쪽이다.
            return false
        }
    }
}
