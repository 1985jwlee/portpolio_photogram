// 피드 라우트.

import { singleton, inject } from 'tsyringe'
import { Elysia } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized, currentUserId } from '@/modules/auth/auth.guard.helper.ts'
import { FeedService } from './feed.service.ts'
import { respond, TApiEnvelope } from '@/dto/dto.common.ts'
import { TCursorQuery } from '@/configs/pgschema/typebox.ts'
import { env } from '@/configs/configs.ts'

@singleton()
export class FeedController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(FeedService) private readonly feed: FeedService,
    ) { super() }

    routes() {
        return new Elysia().use(this.homeRoutes()).use(this.exploreRoutes())
    }

    private homeRoutes() {
        return new Elysia({ prefix: '/api/feed' }).use(this.instrument())
            .use(this.guard.authguard())

            .get('/home', async ({ authority, query }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.feed.readHome(
                    authority.userId!, query.cursor, query.limit ?? env.limits.feedPageSize,
                ))
            }, {
                query: TCursorQuery,
                response: TApiEnvelope,
                detail: {
                    summary: '홈 타임라인',
                    description: '하이브리드 팬아웃 — 일반 계정은 캐시(push), 고팔로워 계정은 조회 시점 병합(pull).',
                    tags: ['feed'],
                },
            })
    }

    /** 탐색은 비로그인도 볼 수 있다. 로그인하면 가시성 필터에 팔로우 관계가 반영된다. */
    private exploreRoutes() {
        return new Elysia({ prefix: '/api/feed' }).use(this.instrument())
            .use(this.guard.authguard({ optional: true }))

            .get('/explore', async ({ authority, query }) => {
                return respond(await this.feed.readExplore(
                    currentUserId(authority), query.cursor, query.limit ?? env.limits.feedPageSize,
                ))
            }, {
                query: TCursorQuery,
                response: TApiEnvelope,
                detail: { summary: '탐색 (공개 게시물 최신순)', tags: ['feed'] },
            })
    }
}
