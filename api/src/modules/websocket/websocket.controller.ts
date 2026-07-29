// WebSocket 엔드포인트.
//
// 업그레이드 시점에 HTTP 라우트와 동일하게 인증한다. 첫 메시지로 인증을 미루면 익명 소켓이
// 이미 레지스트리에 등록된 창이 생긴다.

import { singleton, inject } from 'tsyringe'
import { Elysia, t } from 'elysia'
import { AuthGuard } from '@/coremodules/authguard.coremodule.ts'
import { WebSocketService } from './websocket.service.ts'
import { ALL_WS_TOPICS } from './websocket.topics.ts'
import { ResponseCodes } from '@/dto/dto.responsecode.ts'
import { newSessionId } from '@/coremodules/idgenerator.coremodule.ts'
import { consoleLogWarning } from '@/coremodules/helper.coremodule.ts'
import type { TUserRole } from '@/dto/dto.common.ts'
import type { WebSocketClient } from './websocket.service.ts'

const CLIENT_FRAME = t.Object({
    action: t.Union([t.Literal('subscribe'), t.Literal('unsubscribe'), t.Literal('ping')]),
    topics: t.Optional(t.Array(t.String({ maxLength: 64 }), { maxItems: 20 })),
})

@singleton()
export class WebSocketController {
    constructor(
        @inject(AuthGuard) private readonly guard: AuthGuard,
        @inject(WebSocketService) private readonly sockets: WebSocketService,
    ) {}

    routes() {
        return (
            new Elysia()
                .use(this.guard.authguard())
                .ws('/ws/v1', {
                    body: CLIENT_FRAME,

                    open: (ws) => {
                        const data = ws.data as { authority?: { authcode: ResponseCodes; userId?: string; role?: TUserRole }; clientId?: string }
                        const authority = data.authority

                        if (!authority || authority.authcode !== ResponseCodes.SUCCESS) {
                            ws.send(JSON.stringify({ code: authority?.authcode ?? ResponseCodes.JWT_ERROR }))
                            ws.close()
                            return
                        }

                        const client: WebSocketClient = {
                            id: newSessionId(),
                            userId: authority.userId!,
                            role: authority.role ?? 'USER',
                            subscriptions: new Set<string>(),
                            send: (frame) => ws.send(frame),
                            close: () => ws.close(),
                        }
                        data.clientId = client.id
                        this.sockets.register(client)

                        ws.send(JSON.stringify({
                            code: ResponseCodes.SUCCESS,
                            data: { clientId: client.id, availableTopics: ALL_WS_TOPICS },
                        }))
                    },

                    message: (ws, frame) => {
                        const clientId = (ws.data as { clientId?: string }).clientId
                        if (!clientId) return

                        switch (frame.action) {
                            case 'ping':
                                // 하트비트. 모바일에서 백그라운드 전환 후 소켓이 조용히 죽는
                                // 경우를 클라이언트가 감지할 수 있게 한다.
                                ws.send(JSON.stringify({ code: ResponseCodes.SUCCESS, data: { pong: Date.now() } }))
                                return

                            case 'subscribe': {
                                const result = this.sockets.subscribe(clientId, frame.topics ?? [])
                                if (result.rejected.length > 0) {
                                    consoleLogWarning('WS 구독 거부 (역할)', { clientId, rejected: result.rejected })
                                }
                                ws.send(JSON.stringify({ code: ResponseCodes.SUCCESS, data: result }))
                                return
                            }

                            case 'unsubscribe':
                                ws.send(JSON.stringify({ code: ResponseCodes.SUCCESS }))
                                return
                        }
                    },

                    close: (ws) => {
                        const clientId = (ws.data as { clientId?: string }).clientId
                        if (clientId) this.sockets.unregister(clientId)
                    },
                })
        )
    }
}
