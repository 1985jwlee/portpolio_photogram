// 댓글.
//
// 대댓글은 1단계까지만 허용한다. 임의 깊이는 재귀 조회와 "깊이 40 을 어떻게 그릴 것인가" 를
// 요구하는데, 실제 SNS UI 는 그렇게 보여주지 않는다.

import { singleton, inject } from 'tsyringe'
import { ResponseCodes, DBResultCodes, mapDbResult } from '@/dto/dto.responsecode.ts'
import type { ApiResult, CursorPage } from '@/dto/dto.common.ts'
import { env } from '@/configs/configs.ts'
import { TOPICS } from '@/configs/kafka.topics.ts'
import {
    PostgresConnect, CommentRepository, PostRepository, UserRepository, FollowRepository, OutboxRepository,
} from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { EventCodec } from '@/coremodules/messagequeue/event.codec.ts'
import { toOutboxPayload } from '@/coremodules/messagequeue/outbox.relay.coremodule.ts'
import { canViewPost } from '@/modules/usecases/usecase.visibility.ts'
import { encodeCursor, decodeCursor, truncateBody } from './comment.helper.ts'

export interface CommentView {
    id: string
    postId: string
    author: { id: string; username: string; displayName: string; avatarUrl: string | null }
    parentId: string | null
    body: string
    createdAt: string
}

@singleton()
export class CommentService {
    constructor(
        @inject(PostgresConnect) private readonly conn: PostgresConnect,
        @inject(CommentRepository) private readonly comments: CommentRepository,
        @inject(PostRepository) private readonly posts: PostRepository,
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(FollowRepository) private readonly follows: FollowRepository,
        @inject(OutboxRepository) private readonly outbox: OutboxRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(IdGenerator) private readonly idgen: IdGenerator,
        @inject(EventCodec) private readonly codec: EventCodec,
    ) {}

    async create(
        postId: string, authorId: string, body: string, parentId: string | undefined, traceId: string,
    ): Promise<ApiResult<{ commentId: string }>> {
        const post = await this.posts.readById(postId)
        if (post.code !== DBResultCodes.SUCCESS || !post.data) return { code: ResponseCodes.NOT_FOUND }

        const postAuthor = await this.users.readById(post.data.authorId)
        if (postAuthor.code !== DBResultCodes.SUCCESS || !postAuthor.data) return { code: ResponseCodes.NOT_FOUND }

        // 볼 수 없는 게시물에는 댓글도 달 수 없다. 조회 라우트에만 가시성을 걸고 쓰기 라우트를
        // 빠뜨리면, 비공개 게시물의 존재와 id 를 아는 사람이 댓글로 개입할 수 있다.
        const visible = await canViewPost(
            { authorId: post.data.authorId, visibility: post.data.visibility, authorIsPrivate: postAuthor.data.isPrivate },
            authorId,
            this.follows,
        )
        if (!visible) return { code: ResponseCodes.NOT_VISIBLE }

        let parentAuthorId: string | null = null
        if (parentId) {
            const parent = await this.comments.readById(parentId)
            if (parent.code !== DBResultCodes.SUCCESS || !parent.data) return { code: ResponseCodes.NOT_FOUND }
            // 대댓글의 대댓글을 막는다. parentId 가 이미 자식이면 거부한다.
            if (parent.data.parentId !== null) return { code: ResponseCodes.INVALID_REQUEST_DATA }
            if (parent.data.postId !== postId) return { code: ResponseCodes.INVALID_REQUEST_DATA }
            parentAuthorId = parent.data.authorId
        }

        const commentId = this.idgen.next()
        const created = await this.comments.create({
            id: commentId, postId, authorId, parentId: parentId ?? null, body,
        })
        if (created.code !== DBResultCodes.SUCCESS) return { code: mapDbResult(created.code) }

        await this.posts.bumpCounter(postId, 'commentCount', 1)
        await this.cache.bumpPostCounter(postId, 'comment', 1)

        await this.emitCommentEvent({
            postId,
            postAuthorId: post.data.authorId,
            commentId,
            actorId: authorId,
            parentCommentId: parentId,
            parentAuthorId,
            preview: truncateBody(body, 120),
        }, traceId)

        return { code: ResponseCodes.SUCCESS, data: { commentId } }
    }

    async list(
        postId: string, viewerId: string | null, cursor: string | undefined, limit: number,
    ): Promise<ApiResult<CursorPage<CommentView>>> {
        const post = await this.posts.readById(postId)
        if (post.code !== DBResultCodes.SUCCESS || !post.data) return { code: ResponseCodes.NOT_FOUND }

        const postAuthor = await this.users.readById(post.data.authorId)
        if (postAuthor.code !== DBResultCodes.SUCCESS || !postAuthor.data) return { code: ResponseCodes.NOT_FOUND }

        const visible = await canViewPost(
            { authorId: post.data.authorId, visibility: post.data.visibility, authorIsPrivate: postAuthor.data.isPrivate },
            viewerId,
            this.follows,
        )
        if (!visible) return { code: ResponseCodes.NOT_VISIBLE }

        const rows = await this.comments.readByPost(postId, decodeCursor(cursor), limit + 1)
        if (rows.code === DBResultCodes.EMPTY) {
            return { code: ResponseCodes.EMPTY_RESULT, data: { items: [], nextCursor: null } }
        }
        if (rows.code !== DBResultCodes.SUCCESS || !rows.data) return { code: mapDbResult(rows.code) }

        const hasMore = rows.data.length > limit
        const page = hasMore ? rows.data.slice(0, limit) : rows.data

        // 작성자 정보를 한 번에 모은다. 댓글마다 조회하면 20건짜리 목록이 21번의 왕복이 된다.
        const authorIds = [...new Set(page.map((c) => c.authorId))]
        const authors = await Promise.all(authorIds.map((id) => this.users.readById(id)))
        const authorById = new Map(
            authors.filter((r) => r.code === DBResultCodes.SUCCESS && r.data).map((r) => [r.data!.id, r.data!]),
        )

        const items: CommentView[] = []
        for (const row of page) {
            const author = authorById.get(row.authorId)
            if (!author) continue
            items.push({
                id: row.id,
                postId: row.postId,
                author: {
                    id: author.id, username: author.username,
                    displayName: author.displayName, avatarUrl: author.avatarUrl,
                },
                parentId: row.parentId,
                body: row.body,
                createdAt: row.createdAt.toISOString(),
            })
        }

        const last = page[page.length - 1]
        return {
            code: ResponseCodes.SUCCESS,
            data: {
                items,
                nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
            },
        }
    }

    /**
     * 삭제.
     *
     * 댓글 작성자 또는 게시물 작성자가 지울 수 있다. 후자가 필요한 이유는 자기 게시물의
     * 스팸 댓글을 스스로 치울 수 있어야 하기 때문이다.
     */
    async remove(commentId: string, requesterId: string): Promise<ApiResult<never>> {
        const comment = await this.comments.readById(commentId)
        if (comment.code !== DBResultCodes.SUCCESS || !comment.data) return { code: ResponseCodes.NOT_FOUND }

        const post = await this.posts.readById(comment.data.postId)
        const isPostOwner = post.code === DBResultCodes.SUCCESS && post.data?.authorId === requesterId
        const isCommentAuthor = comment.data.authorId === requesterId
        if (!isCommentAuthor && !isPostOwner) return { code: ResponseCodes.FORBIDDEN }

        // 게시물 작성자가 지우는 경우 소유권 조건을 WHERE 에 넣을 수 없으므로 실제 작성자 id 로
        // 호출한다. 위에서 권한을 이미 확정했다.
        const deleted = await this.comments.softDelete(commentId, comment.data.authorId)
        if (deleted.code !== DBResultCodes.SUCCESS) return { code: ResponseCodes.DATABASE_EXCEPTION }
        if (!deleted.data?.deleted) return { code: ResponseCodes.NOT_FOUND }

        await this.posts.bumpCounter(comment.data.postId, 'commentCount', -1)
        await this.cache.bumpPostCounter(comment.data.postId, 'comment', -1)
        return { code: ResponseCodes.SUCCESS }
    }

    private async emitCommentEvent(input: {
        postId: string; postAuthorId: string; commentId: string; actorId: string
        parentCommentId: string | undefined; parentAuthorId: string | null; preview: string
    }, traceId: string): Promise<void> {
        // 자기 글에 자기가 단 댓글은 알림 대상이 아니다. 다만 대댓글이면 원댓글 작성자에게는
        // 알림이 가야 하므로, 이벤트 자체를 막지 않고 컨슈머가 판단하도록 정보를 모두 싣는다.
        if (input.postAuthorId === input.actorId && !input.parentAuthorId) return

        const envelope = this.codec.build('ENGAGEMENT_COMMENTED', {
            postId: input.postId,
            postAuthorId: input.postAuthorId,
            commentId: input.commentId,
            actorId: input.actorId,
            parentCommentId: input.parentCommentId,
            parentAuthorId: input.parentAuthorId ?? undefined,
            preview: input.preview,
        }, traceId)

        await this.conn.transaction(async (tx) => {
            await this.outbox.append(tx, {
                id: this.idgen.next(),
                topic: TOPICS.ENGAGEMENT_COMMENTED,
                partitionKey: input.postId,
                payload: toOutboxPayload(envelope),
            })
        })
    }
}

export const MAX_COMMENT_LENGTH = env.limits.maxCommentLength
