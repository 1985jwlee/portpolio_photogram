// 게시물 명령 측 (CQS).
//
// 읽기와 쓰기를 나눈 이유는 위험도가 다르기 때문이다. 읽기는 멱등이고 캐시 대상이지만,
// 쓰기는 아웃박스·카운터·팬아웃이 한 트랜잭션 경계 안에서 맞아떨어져야 한다. 한 클래스에
// 두면 읽기가 원하는 캐싱이 그러면 안 되는 코드 바로 옆에 붙는다.

import { singleton, inject } from 'tsyringe'
import { eq, sql } from 'drizzle-orm'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import type { TVisibility } from '@/configs/types.ts'
import { env } from '@/configs/configs.ts'
import { TOPICS } from '@/configs/kafka.topics.ts'
import * as schema from '@/configs/pgschema/schema.ts'
import {
    PostgresConnect, PostRepository, UserRepository, OutboxRepository, LikeRepository,
} from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { EventCodec } from '@/coremodules/messagequeue/event.codec.ts'
import { toOutboxPayload } from '@/coremodules/messagequeue/outbox.relay.coremodule.ts'
import { consoleLog } from '@/coremodules/helper.coremodule.ts'

export interface CreatePostInput {
    authorId: string
    caption?: string | undefined
    location?: string | undefined
    visibility?: TVisibility | undefined
    mediaIds: string[]
    traceId: string
}

export interface IPostCommandService {
    create(input: CreatePostInput): Promise<ApiResult<{ postId: string; status: string }>>
    remove(postId: string, authorId: string, traceId: string): Promise<ApiResult<never>>
    like(postId: string, userId: string, traceId: string): Promise<ApiResult<{ liked: boolean }>>
    unlike(postId: string, userId: string, traceId: string): Promise<ApiResult<{ liked: boolean }>>
}

@singleton()
export class PostCommandService implements IPostCommandService {
    constructor(
        @inject(PostgresConnect) private readonly conn: PostgresConnect,
        @inject(PostRepository) private readonly posts: PostRepository,
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(LikeRepository) private readonly likes: LikeRepository,
        @inject(OutboxRepository) private readonly outbox: OutboxRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(IdGenerator) private readonly idgen: IdGenerator,
        @inject(EventCodec) private readonly codec: EventCodec,
    ) {}

    /**
     * 게시물 생성.
     *
     * 게시물 행 · 미디어 연결 · 작성자 카운터 · 아웃박스 이벤트가 **한 트랜잭션**에 들어간다.
     * 아웃박스를 밖으로 빼면 커밋 성공 후 발행 실패 시 이벤트가 영구히 사라지고, 그 게시물은
     * 아무의 타임라인에도 들어가지 않은 채 작성자 프로필에만 남는다.
     *
     * 상태는 PENDING_MEDIA 로 시작한다. 이미지 파생본 생성은 수 초가 걸리는데 그것을 기다리면
     * 작성 요청 자체가 느려지고, 기다리지 않고 PUBLISHED 로 두면 깨진 이미지가 노출된다.
     */
    async create(input: CreatePostInput): Promise<ApiResult<{ postId: string; status: string }>> {
        if (input.mediaIds.length === 0 || input.mediaIds.length > env.limits.maxMediaPerPost) {
            return { code: ResponseCodes.INVALID_REQUEST_DATA }
        }

        // 붙이려는 미디어가 전부 본인 것인지 확인한다. 이 검사가 없으면 남이 발급받은
        // mediaId 를 자기 글에 붙일 수 있고, 타인의 이미지가 내 게시물로 노출된다.
        // 중복도 여기서 막는다 — 같은 mediaId 두 개는 post_media_media_uq 위반이 되어
        // 트랜잭션 전체를 굴린 뒤에야 실패한다.
        if (new Set(input.mediaIds).size !== input.mediaIds.length) {
            return { code: ResponseCodes.INVALID_REQUEST_DATA }
        }
        // 이미 처리가 끝난 미디어는 그 결과를 함께 가져온다. 처리 완료가 이 요청보다 먼저
        // 도착했을 수 있고(컨슈머가 대기 기록에 붙여둔다), 그것을 무시하면 게시물이
        // PENDING_MEDIA 에서 내려오지 못한다.
        const prepared = new Map<string, schema.TPostMediaRow['variants']>()
        for (const mediaId of input.mediaIds) {
            const pending = await this.cache.readPendingMedia(mediaId)
            if (!pending || pending.ownerId !== input.authorId) {
                return { code: ResponseCodes.INVALID_REQUEST_DATA }
            }
            if (pending.variants) {
                prepared.set(mediaId, pending.variants as schema.TPostMediaRow['variants'])
            }
        }

        const postId = this.idgen.next()

        try {
            await this.conn.transaction(async (tx) => {
                const readyCount = prepared.size
                const allReady = readyCount === input.mediaIds.length

                await tx.insert(schema.postData).values({
                    id: postId,
                    authorId: input.authorId,
                    caption: input.caption ?? null,
                    location: input.location ?? null,
                    visibility: input.visibility ?? 'PUBLIC',
                    status: allReady ? 'PUBLISHED' : 'PENDING_MEDIA',
                    mediaCount: input.mediaIds.length,
                    readyMediaCount: readyCount,
                })

                await tx.insert(schema.postMediaData).values(
                    input.mediaIds.map((mediaId, position) => {
                        const variants = prepared.get(mediaId)
                        return variants
                            ? { postId, mediaId, position, status: 'READY', variants }
                            : { postId, mediaId, position, status: 'PENDING' }
                    }),
                )

                await tx.update(schema.userData)
                    .set({ postCount: sql`${schema.userData.postCount} + 1` })
                    .where(eq(schema.userData.id, input.authorId))

                const envelope = this.codec.build('POST_CREATED', {
                    postId,
                    authorId: input.authorId,
                    caption: input.caption ?? '',
                    visibility: toProtoVisibility(input.visibility ?? 'PUBLIC'),
                    mediaIds: input.mediaIds,
                    locationLabel: input.location,
                    createdAt: new Date(),
                }, input.traceId)

                await this.outbox.append(tx, {
                    id: this.idgen.next(),
                    topic: TOPICS.POST_CREATED,
                    // 작성자로 키를 잡는다. 한 작성자의 생성→삭제가 파티션 간에 뒤집히면
                    // 삭제가 먼저 도착해 고아 타임라인 행이 남는다.
                    partitionKey: input.authorId,
                    payload: toOutboxPayload(envelope),
                })
            })
        } catch {
            return { code: ResponseCodes.DATABASE_EXCEPTION }
        }

        consoleLog('게시물 생성', { postId, authorId: input.authorId, mediaCount: input.mediaIds.length })
        // 실제 상태를 돌려준다. 항상 PENDING_MEDIA 로 답하면, 이미 준비된 미디어로 만든
        // 게시물에도 클라이언트가 "처리 중" 플레이스홀더를 그린다.
        return {
            code: ResponseCodes.SUCCESS,
            data: { postId, status: prepared.size === input.mediaIds.length ? 'PUBLISHED' : 'PENDING_MEDIA' },
        }
    }

    /**
     * 삭제(소프트).
     *
     * 소유권 검사를 UPDATE 의 WHERE 절에 넣는다. 조회 후 비교하는 방식은 그 사이의 경합을
     * 남기고, 무엇보다 검사를 잊은 경로가 생기기 쉽다.
     */
    async remove(postId: string, authorId: string, traceId: string): Promise<ApiResult<never>> {
        const found = await this.posts.readById(postId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        const deleted = await this.posts.softDelete(postId, authorId)
        if (deleted.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }
        // 0행 갱신 = 남의 글이거나 이미 삭제됨. 둘을 구분해 알려주면 존재 여부가 새어 나간다.
        if (!deleted.data?.deleted) return { code: ResponseCodes.FORBIDDEN }

        try {
            await this.conn.transaction(async (tx) => {
                await tx.update(schema.userData)
                    .set({ postCount: sql`greatest(0, ${schema.userData.postCount} - 1)` })
                    .where(eq(schema.userData.id, authorId))

                const envelope = this.codec.build('POST_DELETED', {
                    postId, authorId, mediaIds: [],
                }, traceId)

                await this.outbox.append(tx, {
                    id: this.idgen.next(),
                    topic: TOPICS.POST_DELETED,
                    partitionKey: authorId,
                    payload: toOutboxPayload(envelope),
                })
            })
        } catch {
            // 행은 이미 삭제 표시됐다. 이벤트 발행에 실패해도 사용자에게는 성공이며,
            // 타임라인 정리는 다음 조회에서 존재하지 않는 게시물이 걸러지며 수습된다.
            return { code: ResponseCodes.SUCCESS }
        }

        return { code: ResponseCodes.SUCCESS }
    }

    /**
     * 좋아요.
     *
     * 복합 PK 가 중복을 막으므로 더블탭은 자연히 멱등하다. `created=false` 면 이미 눌린
     * 상태이고, 이때 카운터를 또 올리지 않는 것이 핵심이다.
     */
    async like(postId: string, userId: string, traceId: string): Promise<ApiResult<{ liked: boolean }>> {
        const found = await this.posts.readById(postId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        const inserted = await this.likes.create(postId, userId)
        if (inserted.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }
        if (!inserted.data?.created) return { code: ResponseCodes.SUCCESS, data: { liked: true } }

        await this.posts.bumpCounter(postId, 'likeCount', 1)
        await this.cache.bumpPostCounter(postId, 'like', 1)
        await this.emitEngagement(postId, found.data.authorId, userId, true, traceId)

        return { code: ResponseCodes.SUCCESS, data: { liked: true } }
    }

    async unlike(postId: string, userId: string, traceId: string): Promise<ApiResult<{ liked: boolean }>> {
        const found = await this.posts.readById(postId)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        const removed = await this.likes.remove(postId, userId)
        if (removed.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }
        if (!removed.data?.removed) return { code: ResponseCodes.SUCCESS, data: { liked: false } }

        await this.posts.bumpCounter(postId, 'likeCount', -1)
        await this.cache.bumpPostCounter(postId, 'like', -1)
        await this.emitEngagement(postId, found.data.authorId, userId, false, traceId)

        return { code: ResponseCodes.SUCCESS, data: { liked: false } }
    }

    /**
     * 좋아요/취소를 같은 토픽으로 흘린다.
     *
     * 별도 토픽으로 나누면 두 이벤트가 다른 파티션에 실려 순서가 뒤집힐 수 있고, 알림
     * 서비스가 "취소 후 좋아요" 로 잘못 해석해 취소된 알림을 다시 띄운다.
     */
    private async emitEngagement(
        postId: string, postAuthorId: string, actorId: string, liked: boolean, traceId: string,
    ): Promise<void> {
        // 자기 글 좋아요는 알림 대상이 아니다. 이벤트 자체를 내지 않아 컨슈머가 매번
        // 같은 판정을 반복하지 않게 한다.
        if (postAuthorId === actorId) return

        const envelope = this.codec.build('ENGAGEMENT_LIKED', {
            postId, postAuthorId, actorId, liked,
        }, traceId)

        await this.conn.transaction(async (tx) => {
            await this.outbox.append(tx, {
                id: this.idgen.next(),
                topic: TOPICS.ENGAGEMENT_LIKED,
                partitionKey: postId,
                payload: toOutboxPayload(envelope),
            })
        })
    }
}

/** core.visibility → protobuf enum. 문자열이 아니라 의미를 맞춘다. */
function toProtoVisibility(v: TVisibility): number {
    switch (v) {
        case 'PUBLIC': return 1
        case 'FOLLOWERS': return 2
        case 'PRIVATE': return 3
    }
}
