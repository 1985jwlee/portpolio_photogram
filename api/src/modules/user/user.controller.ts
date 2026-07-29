// 프로필 · 팔로우 라우트.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized, currentUserId } from '@/modules/auth/auth.guard.helper.ts'
import { UserService } from './user.service.ts'
import { AccountService } from '@/modules/auth/account.service.ts'
import { respond, TApiEnvelope } from '@/dto/dto.common.ts'
import { TUpdateProfileRequest } from '@/configs/pgschema/typebox.ts'

const TUsernameParam = t.Object({ username: t.String({ minLength: 1, maxLength: 30 }) })

@singleton()
export class UserController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(UserService) private readonly users: UserService,
        @inject(AccountService) private readonly account: AccountService,
    ) { super() }

    routes() {
        return new Elysia().use(this.readRoutes()).use(this.writeRoutes())
    }

    /** optional 가드 — 비로그인도 프로필 헤더는 볼 수 있고, 로그인하면 관계 정보가 채워진다. */
    private readRoutes() {
        return new Elysia({ prefix: '/api/users' }).use(this.instrument())
            .use(this.guard.authguard({ optional: true }))

            .get('/:username', async ({ authority, params }) => {
                return respond(await this.users.getProfile(params.username, currentUserId(authority)))
            }, {
                params: TUsernameParam,
                response: TApiEnvelope,
                detail: { summary: '프로필 조회', tags: ['user'] },
            })
    }

    private writeRoutes() {
        return new Elysia({ prefix: '/api/users' }).use(this.instrument())
            .use(this.guard.authguard())

            .patch('/me', async ({ authority, body }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.account.updateProfile(authority.userId!, body))
            }, {
                body: TUpdateProfileRequest,
                response: TApiEnvelope,
                detail: { summary: '내 프로필 수정', tags: ['user'] },
            })

            .post('/:username/follow', async ({ authority, params, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                // 비공개 계정이면 status=PENDING 이 돌아온다. 클라이언트는 이 값으로
                // "팔로잉" 과 "요청됨" 버튼을 구분한다.
                return respond(await this.users.follow(authority.userId!, params.username, traceId))
            }, {
                params: TUsernameParam,
                response: TApiEnvelope,
                detail: { summary: '팔로우 (비공개 계정이면 요청)', tags: ['user'] },
            })

            .delete('/:username/follow', async ({ authority, params, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.users.unfollow(authority.userId!, params.username, traceId))
            }, {
                params: TUsernameParam,
                response: TApiEnvelope,
                detail: { summary: '언팔로우 (멱등)', tags: ['user'] },
            })

            .post('/:username/follow/accept', async ({ authority, params, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                // 내 계정에 대한 요청만 승인할 수 있다 — 승인 주체는 항상 인증된 본인이다.
                return respond(await this.users.acceptRequest(authority.userId!, params.username, traceId))
            }, {
                params: TUsernameParam,
                response: TApiEnvelope,
                detail: { summary: '팔로우 요청 승인', tags: ['user'] },
            })
    }
}
