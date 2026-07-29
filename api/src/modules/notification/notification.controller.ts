// 알림 라우트.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized } from '@/modules/auth/auth.guard.helper.ts'
import { NotificationService } from './notification.service.ts'
import { respond, TApiEnvelope } from '@/dto/dto.common.ts'
import { TCursorQuery } from '@/configs/pgschema/typebox.ts'
import { env } from '@/configs/configs.ts'

@singleton()
export class NotificationController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(NotificationService) private readonly notifications: NotificationService,
    ) { super() }

    routes() {
        return new Elysia({ prefix: '/api/notifications' }).use(this.instrument())
            .use(this.guard.authguard())

            .get('/', async ({ authority, query }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.notifications.readList(
                    authority.userId!, query.cursor, query.limit ?? env.limits.feedPageSize,
                ))
            }, {
                query: TCursorQuery,
                response: TApiEnvelope,
                detail: { summary: '알림 목록', tags: ['notification'] },
            })

            .get('/unread-count', async ({ authority }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.notifications.readUnreadCount(authority.userId!))
            }, {
                response: TApiEnvelope,
                detail: { summary: '미읽음 개수', tags: ['notification'] },
            })

            .post('/read', async ({ authority, body }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                // 수신자는 항상 토큰의 주체다. 본문으로 받으면 남의 알림을 읽음 처리할 수 있다.
                return respond(await this.notifications.markRead(authority.userId!, body.ids ?? []))
            }, {
                body: t.Object({ ids: t.Optional(t.Array(t.String({ format: 'uuid' }), { maxItems: 100 })) }),
                response: TApiEnvelope,
                detail: {
                    summary: '읽음 처리',
                    description: 'ids 를 생략하면 전체를 읽음으로 만든다.',
                    tags: ['notification'],
                },
            })
    }
}
