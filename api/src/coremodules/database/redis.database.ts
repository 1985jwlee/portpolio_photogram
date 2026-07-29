// Redis 코어모듈 — 세션·레이트리밋·카운터·타임라인 캐시·실시간 채널.
//
// 클라이언트를 두 개 둔다. 구독 모드 커넥션은 일반 명령을 실행할 수 없다(Redis 제약). 하나를
// 공유하면 누군가 subscribe 를 호출한 순간부터 다른 모든 명령이 런타임 에러가 된다.
//
// 키 문자열은 RedisSchema(configs/kafka.topics.ts) 한 곳에만 있고, 이 클래스는 스키마별
// get/set/del 메서드만 노출한다.

import { singleton } from 'tsyringe'
import Redis from 'ioredis'
import { env } from '@/configs/configs.ts'
import { RedisSchema, TIMELINE_MAX_LENGTH } from '@/configs/kafka.topics.ts'

/** presign 발급 후 업로드/처리를 기다리는 미디어. variants 는 처리 완료가 먼저 도착했을 때만 채워진다. */
export interface PendingMedia {
    ownerId: string
    objectKey: string
    mimeType: string
    variants?: unknown
}
import { consoleLogError, consoleLogWarning } from '@/coremodules/helper.coremodule.ts'

export interface RateLimitResult {
    allowed: boolean
    remaining: number
    resetSeconds: number
}

@singleton()
export class RedisCacheManager {
    private readonly client: Redis
    /** 구독 전용. 실시간 브리지가 사용한다. */
    readonly subscriber: Redis

    constructor() {
        this.client = this.createClient('command')
        this.subscriber = this.createClient('subscriber')
    }

    private createClient(role: string): Redis {
        const client = new Redis(env.redis.url, {
            maxRetriesPerRequest: 2,
            enableReadyCheck: true,
            retryStrategy: (times) => Math.min(times * 200, 3000),
        })
        client.on('error', (error) => consoleLogError(`redis:${role}`, error))
        return client
    }

    // ------------------------------------------------------------- 세션/토큰

    async setRefreshToken(jti: string, userId: string): Promise<void> {
        const { key, ttl } = RedisSchema.refreshToken(jti)
        await this.client.set(key, userId, 'EX', ttl)
    }

    /**
     * 리프레시 토큰 1회 소비.
     *
     * GETDEL 이다. GET 후 DEL 로 나누면 탈취된 토큰이 정상 토큰과 동시에 교환될 수 있는 창이
     * 남는다 — 로테이션 방식의 리프레시는 "정확히 한 번" 이 전제다.
     */
    async consumeRefreshToken(jti: string): Promise<string | null> {
        return this.client.getdel(RedisSchema.refreshToken(jti).key)
    }

    async revokeAllSessions(userId: string): Promise<void> {
        // SCAN 을 쓴다. KEYS 는 단일 스레드 서버를 키스페이스 전체 동안 붙잡아 다른 모든
        // 클라이언트를 멈춰 세운다.
        const stream = this.client.scanStream({ match: RedisSchema.sessionScan(userId), count: 100 })
        for await (const keys of stream) {
            const batch = keys as string[]
            if (batch.length > 0) await this.client.unlink(...batch)
        }
    }

    // ------------------------------------------------------------------- MFA

    async setMfaChallenge(jti: string, userId: string): Promise<void> {
        const { key, ttl } = RedisSchema.mfaChallenge(jti)
        await this.client.set(key, userId, 'EX', ttl)
    }

    async readMfaChallenge(jti: string): Promise<string | null> {
        return this.client.get(RedisSchema.mfaChallenge(jti).key)
    }

    async clearMfaChallenge(jti: string): Promise<void> {
        await this.client.del(RedisSchema.mfaChallenge(jti).key)
    }

    // ------------------------------------------------------------ 업로드 대기


    /** presign 발급 시 기록. 게시물 작성이 이 값으로 소유자를 검증한다. */
    async setPendingMedia(mediaId: string, value: PendingMedia): Promise<void> {
        const { key, ttl } = RedisSchema.pendingMedia(mediaId)
        await this.client.set(key, JSON.stringify(value), 'EX', ttl)
    }

    /**
     * 처리 완료 결과를 대기 기록에 붙인다.
     *
     * media.processed 가 게시물 작성보다 먼저 도착할 수 있다(업로드 통지 → 처리 완료가
     * 사용자의 "게시" 버튼보다 빠른 경우). 그때 결과를 버리면 게시물이 PENDING_MEDIA 에
     * 영구히 남는다 — 작성자에게는 "이미지가 영원히 준비 중" 으로 보인다.
     */
    async attachMediaVariants(mediaId: string, variants: unknown): Promise<boolean> {
        const current = await this.readPendingMedia(mediaId)
        if (!current) return false
        const { key, ttl } = RedisSchema.pendingMedia(mediaId)
        await this.client.set(key, JSON.stringify({ ...current, variants }), 'EX', ttl)
        return true
    }

    async readPendingMedia(mediaId: string): Promise<PendingMedia | null> {
        const raw = await this.client.get(RedisSchema.pendingMedia(mediaId).key)
        if (!raw) return null
        try {
            return JSON.parse(raw) as PendingMedia
        } catch {
            // 깨진 값은 없는 것과 같게 다룬다. 여기서 던지면 업로드 하나 때문에 게시가 막힌다.
            return null
        }
    }

    /**
     * 업로드 대기 기록을 소비한다(읽고 지운다).
     *
     * GETDEL 을 쓴다. 읽고 나서 지우면 두 요청이 같은 mediaId 를 동시에 통과할 수 있다.
     */
    async consumePendingMedia(mediaId: string): Promise<PendingMedia | null> {
        const raw = await this.client.getdel(RedisSchema.pendingMedia(mediaId).key)
        if (!raw) return null
        try {
            return JSON.parse(raw) as PendingMedia
        } catch {
            return null
        }
    }

    async incrMfaAttempts(userId: string): Promise<number> {
        const { key, ttl } = RedisSchema.mfaAttempts(userId)
        const results = await this.client.multi().incr(key).expire(key, ttl, 'NX').exec()
        return (results?.[0]?.[1] as number) ?? 0
    }

    async readMfaAttempts(userId: string): Promise<number> {
        const raw = await this.client.get(RedisSchema.mfaAttempts(userId).key)
        return raw ? Number(raw) : 0
    }

    async clearMfaAttempts(userId: string): Promise<void> {
        await this.client.del(RedisSchema.mfaAttempts(userId).key)
    }

    // ----------------------------------------------------------- 레이트리밋

    /**
     * 고정 윈도우 카운터.
     *
     * INCR 와 EXPIRE 를 MULTI 로 묶는다. INCR 후 조건부 EXPIRE 로 나누면 그 사이에 프로세스가
     * 죽었을 때 TTL 없는 키가 남고, 그 사용자는 영구히 차단된다.
     */
    async rateLimit(scope: string, identity: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
        const key = RedisSchema.rateLimit(scope, identity)
        try {
            const results = await this.client.multi()
                .incr(key).expire(key, windowSeconds, 'NX').ttl(key).exec()
            const count = (results?.[0]?.[1] as number) ?? 0
            const ttl = (results?.[2]?.[1] as number) ?? windowSeconds
            return { allowed: count <= limit, remaining: Math.max(0, limit - count), resetSeconds: ttl }
        } catch (error) {
            // fail-open. 캐시 장애가 전 사용자 잠금이 되면 안 된다 — 레이트리밋은 남용 방지
            // 장치이지 인가 통제가 아니다.
            consoleLogWarning('레이트리밋 불가 — 요청 허용(fail-open)', { scope, identity })
            consoleLogError('redis.rateLimit', error)
            return { allowed: true, remaining: limit, resetSeconds: windowSeconds }
        }
    }

    // -------------------------------------------------------------- 카운터

    async bumpPostCounter(postId: string, field: 'like' | 'comment', delta: number): Promise<void> {
        try {
            const { key, ttl } = RedisSchema.postCounters(postId)
            await this.client.multi().hincrby(key, field, delta).expire(key, ttl).exec()
        } catch (error) { consoleLogError('redis.bumpPostCounter', error) }
    }

    /** null 은 "캐시 없음". 0 과 구분되어야 호출자가 DB 재적재를 결정할 수 있다. */
    async readPostCounters(postId: string): Promise<{ like: number; comment: number } | null> {
        try {
            const raw = await this.client.hgetall(RedisSchema.postCounters(postId).key)
            if (!raw || Object.keys(raw).length === 0) return null
            return { like: Number(raw.like ?? 0), comment: Number(raw.comment ?? 0) }
        } catch { return null }
    }

    async incrUnread(userId: string, delta = 1): Promise<void> {
        try {
            const { key, ttl } = RedisSchema.unreadCount(userId)
            await this.client.multi().incrby(key, delta).expire(key, ttl).exec()
        } catch (error) { consoleLogError('redis.incrUnread', error) }
    }

    async readUnread(userId: string): Promise<number> {
        try { return Number((await this.client.get(RedisSchema.unreadCount(userId).key)) ?? 0) } catch { return 0 }
    }

    async clearUnread(userId: string): Promise<void> {
        await this.client.del(RedisSchema.unreadCount(userId).key).catch(() => undefined)
    }

    // ------------------------------------------------------------- 타임라인

    /**
     * 팔로워 타임라인에 게시물을 밀어 넣는다.
     *
     * 생성시각을 score 로 쓰는 sorted set + 고정 길이 트림. 트림이 없으면 활동적인 계정을
     * 팔로우한 사용자의 집합이 무한히 커지고, Redis 메모리가 "누구도 스크롤하지 않을 과거"
     * 까지 떠안는다.
     */
    async pushToTimeline(userId: string, postId: string, score: number): Promise<void> {
        const { key, ttl } = RedisSchema.timeline(userId)
        await this.client.multi()
            .zadd(key, score, postId)
            .zremrangebyrank(key, 0, -(TIMELINE_MAX_LENGTH + 1))
            .expire(key, ttl)
            .exec()
    }

    async removeFromTimelines(userIds: string[], postId: string): Promise<void> {
        if (userIds.length === 0) return
        const pipeline = this.client.pipeline()
        for (const userId of userIds) pipeline.zrem(RedisSchema.timeline(userId).key, postId)
        await pipeline.exec()
    }

    /** null = 캐시 미존재(=DB 폴백 필요). 빈 배열 = 캐시는 있는데 결과가 없음. */
    async readTimeline(userId: string, beforeScore: number | null, limit: number): Promise<string[] | null> {
        const { key } = RedisSchema.timeline(userId)
        try {
            if ((await this.client.exists(key)) === 0) return null
            const max = beforeScore === null ? '+inf' : `(${beforeScore}`
            return await this.client.zrevrangebyscore(key, max, '-inf', 'LIMIT', 0, limit)
        } catch (error) {
            consoleLogError('redis.readTimeline', error)
            return null
        }
    }

    // --------------------------------------------------------------- 실시간

    async publishRealtime(userId: string, message: unknown): Promise<void> {
        try {
            await this.client.publish(RedisSchema.realtimeChannel(userId), JSON.stringify(message))
        } catch (error) {
            // best-effort. 알림 행은 이미 커밋됐고, 푸시를 놓친 클라이언트는 다음 조회에서 본다.
            consoleLogError('redis.publishRealtime', error)
        }
    }

    async ping(): Promise<boolean> {
        try { return (await this.client.ping()) === 'PONG' } catch { return false }
    }

    async close(): Promise<void> {
        await Promise.allSettled([this.client.quit(), this.subscriber.quit()])
    }
}
