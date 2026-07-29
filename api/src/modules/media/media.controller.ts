// 미디어 라우트.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { BaseController } from '@/coremodules/base.controller.ts'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { checkAuthorized } from '@/modules/auth/auth.guard.helper.ts'
import { MediaService } from './media.service.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { respond, TApiEnvelope } from '@/dto/dto.common.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import { TUuid } from '@/configs/pgschema/typebox.ts'

@singleton()
export class MediaController extends BaseController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(MediaService) private readonly media: MediaService,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
    ) { super() }

    routes() {
        return new Elysia({ prefix: '/api/media' }).use(this.instrument())
            .use(this.guard.authguard())

            .post('/prepare-upload', async ({ authority, body }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })

                // 업로드 발급도 제한한다. 제한이 없으면 presign 만 대량으로 받아 스토리지에
                // 쓰레기를 채우는 것이 가능하다.
                const limit = await this.cache.rateLimit('media:presign', authority.userId!, 60, 3600)
                if (!limit.allowed) return respond({ code: ResponseCodes.RATE_LIMITED })

                return respond(await this.media.prepareUpload(authority.userId!, body.mimeType, body.bytes))
            }, {
                body: t.Object({
                    mimeType: t.String({ maxLength: 64 }),
                    bytes: t.Integer({ minimum: 1 }),
                }),
                response: TApiEnvelope,
                detail: {
                    summary: '업로드 준비 (presigned URL 발급)',
                    description: '바이트는 api 를 거치지 않는다. 반환된 uploadUrl 로 스토리지에 직접 PUT 한다.',
                    tags: ['media'],
                },
            })

            .post('/:mediaId/uploaded', async ({ authority, params, body, traceId }) => {
                const denied = checkAuthorized(authority)
                if (denied) return respond({ code: denied })
                return respond(await this.media.completeUpload(
                    authority.userId!, params.mediaId, body?.filterPreset, traceId,
                ))
            }, {
                params: t.Object({ mediaId: TUuid }),
                body: t.Optional(t.Object({ filterPreset: t.Optional(t.String({ maxLength: 32 })) })),
                response: TApiEnvelope,
                detail: {
                    summary: '업로드 완료 통지',
                    description: 'media.uploaded 를 발행해 파생본 생성을 요청한다.',
                    tags: ['media'],
                },
            })
    }
}
