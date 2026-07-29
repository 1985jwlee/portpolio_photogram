// 댓글 라우트.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized, currentUserId } from '@/modules/auth/auth.guard.helper.ts'
import { CommentService } from './comment.service.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { respond, TApiEnvelope } from '@/dto/dto.common.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import { TCreateCommentRequest, TCursorQuery, TUuid } from '@/configs/pgschema/typebox.ts'
import { env } from '@/configs/configs.ts'

@singleton()
export class CommentController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(CommentService) private readonly comments: CommentService,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
    ) { super() }

    routes() {
        return new Elysia().use(this.readRoutes()).use(this.writeRoutes())
    }

    private readRoutes() {
        return new Elysia({ prefix: '/api/posts' }).use(this.instrument())
            .use(this.guard.authguard({ optional: true }))

            .get('/:postId/comments', async ({ authority, params, query }) => {
                return respond(await this.comments.list(
                    params.postId,
                    currentUserId(authority),
                    query.cursor,
                    query.limit ?? env.limits.feedPageSize,
                ))
            }, {
                params: t.Object({ postId: TUuid }),
                query: TCursorQuery,
                response: TApiEnvelope,
                detail: { summary: '댓글 목록 (1단계 대댓글)', tags: ['comment'] },
            })
    }

    private writeRoutes() {
        return new Elysia({ prefix: '/api/posts' }).use(this.instrument())
            .use(this.guard.authguard())

            .post('/:postId/comments', async ({ authority, params, body, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })

                // 댓글 도배 제한. 좋아요와 달리 댓글은 알림을 만들어내므로 남용 비용이 크다.
                const limit = await this.cache.rateLimit('comment:create', authority.userId!, 60, 600)
                if (!limit.allowed) return respond({ code: ResponseCodes.RATE_LIMITED })

                return respond(await this.comments.create(
                    params.postId, authority.userId!, body.body, body.parentId, traceId,
                ))
            }, {
                params: t.Object({ postId: TUuid }),
                body: TCreateCommentRequest,
                response: TApiEnvelope,
                detail: { summary: '댓글 작성', tags: ['comment'] },
            })

            .delete('/comments/:commentId', async ({ authority, params }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                // 댓글 작성자 또는 게시물 작성자가 삭제할 수 있다.
                return respond(await this.comments.remove(params.commentId, authority.userId!))
            }, {
                params: t.Object({ commentId: TUuid }),
                response: TApiEnvelope,
                detail: { summary: '댓글 삭제', tags: ['comment'] },
            })
    }
}
