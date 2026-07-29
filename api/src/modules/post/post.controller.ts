// 게시물 라우트.
//
// 세 그룹으로 나눈다: optional 가드(로그인 여부에 따라 내용이 달라지는 공개 조회),
// 인증필요(작성·삭제), 그리고 반응(좋아요). 그룹 경계가 곧 인가 경계다.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized, currentUserId } from '@/modules/auth/auth.guard.helper.ts'
import { PostCommandService } from './post.command.service.ts'
import { PostQueryService } from './post.query.service.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { respond, TApiEnvelope } from '@/dto/dto.common.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import { TCreatePostRequest, TCursorQuery, TUuid } from '@/configs/pgschema/typebox.ts'
import { env } from '@/configs/configs.ts'

@singleton()
export class PostController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(PostCommandService) private readonly command: PostCommandService,
        @inject(PostQueryService) private readonly query: PostQueryService,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
    ) { super() }

    routes() {
        return new Elysia().use(this.readRoutes()).use(this.writeRoutes())
    }

    /** optional 가드 — 비로그인도 공개 게시물을 볼 수 있고, 로그인하면 likedByMe 가 채워진다. */
    private readRoutes() {
        return new Elysia({ prefix: '/api/posts' }).use(this.instrument())
            .use(this.guard.authguard({ optional: true }))

            .get('/:postId', async ({ authority, params }) => {
                return respond(await this.query.getById(params.postId, currentUserId(authority)))
            }, {
                params: t.Object({ postId: TUuid }),
                response: TApiEnvelope,
                detail: { summary: '게시물 상세', tags: ['post'] },
            })

            .get('/by/:username', async ({ authority, params, query }) => {
                return respond(await this.query.listByAuthor(
                    params.username,
                    currentUserId(authority),
                    query.cursor,
                    query.limit ?? env.limits.feedPageSize,
                ))
            }, {
                params: t.Object({ username: t.String({ minLength: 1, maxLength: 30 }) }),
                query: TCursorQuery,
                response: TApiEnvelope,
                detail: { summary: '프로필 게시물 목록', tags: ['post'] },
            })
    }

    private writeRoutes() {
        return new Elysia({ prefix: '/api/posts' }).use(this.instrument())
            .use(this.guard.authguard())

            .post('/', async ({ authority, body, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })

                // 게시 빈도 제한. 스팸 계정이 타임라인을 뒤덮는 것을 막는 최소 방어다.
                const limit = await this.cache.rateLimit('post:create', authority.userId!, 20, 3600)
                if (!limit.allowed) return respond({ code: ResponseCodes.RATE_LIMITED })

                return respond(await this.command.create({
                    authorId: authority.userId!,
                    caption: body.caption,
                    location: body.location,
                    visibility: body.visibility,
                    mediaIds: body.mediaIds,
                    traceId,
                }))
            }, {
                body: TCreatePostRequest,
                response: TApiEnvelope,
                detail: {
                    summary: '게시물 작성',
                    description: 'PENDING_MEDIA 로 생성된다. 미디어 파생본이 전부 준비되면 PUBLISHED 로 전이한다.',
                    tags: ['post'],
                },
            })

            .delete('/:postId', async ({ authority, params, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.command.remove(params.postId, authority.userId!, traceId))
            }, {
                params: t.Object({ postId: TUuid }),
                response: TApiEnvelope,
                detail: { summary: '게시물 삭제', tags: ['post'] },
            })

            .post('/:postId/like', async ({ authority, params, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.command.like(params.postId, authority.userId!, traceId))
            }, {
                params: t.Object({ postId: TUuid }),
                response: TApiEnvelope,
                detail: { summary: '좋아요 (멱등)', tags: ['post'] },
            })

            .delete('/:postId/like', async ({ authority, params, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.command.unlike(params.postId, authority.userId!, traceId))
            }, {
                params: t.Object({ postId: TUuid }),
                response: TApiEnvelope,
                detail: { summary: '좋아요 취소 (멱등)', tags: ['post'] },
            })
    }
}
