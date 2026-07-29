// WebSocket 연결 레지스트리 + 전송.
//
// 한 클래스가 두 인터페이스를 구현한다. DI 에서 두 토큰이 **같은 인스턴스**로 해석되어야
// 한다 — di.ts 에서 두 번째 토큰을 useToken alias 로 건다. useClass 로 걸면 인스턴스가
// 두 개 생기고, 브로드캐스터 쪽 레지스트리가 비어 있게 된다. 에러도 로그도 없이 메시지만
// 전달되지 않는 종류의 버그다.

import { singleton } from 'tsyringe'
import type { TUserRole } from '@/dto/dto.common.ts'
import { isTopicVisibleToRole } from './websocket.topics.ts'
import { consoleLog, consoleLogDebug } from '@/coremodules/helper.coremodule.ts'

export interface WebSocketClient {
    id: string
    userId: string
    role: TUserRole
    subscriptions: Set<string>
    send(data: string): void
    close(): void
}

/** 발행만 하는 소비자(도메인 서비스·실시간 브리지)가 연결 관리 권한을 갖지 않도록 분리한다. */
export interface IWebSocketBroadcaster {
    sendToUser(userId: string, topic: string, payload: unknown): number
    broadcastToTopic(topic: string, payload: unknown): number
}

export interface IWebSocketService extends IWebSocketBroadcaster {
    register(client: WebSocketClient): void
    unregister(clientId: string): void
    subscribe(clientId: string, topics: string[]): { accepted: string[]; rejected: string[] }
    connectionCount(): number
    isOnline(userId: string): boolean
}

@singleton()
export class WebSocketService implements IWebSocketService {
    private readonly clients = new Map<string, WebSocketClient>()
    /** userId → clientId 집합. 한 사용자가 웹·모바일 등 여러 기기로 접속한다. */
    private readonly byUser = new Map<string, Set<string>>()

    register(client: WebSocketClient): void {
        this.clients.set(client.id, client)
        const set = this.byUser.get(client.userId) ?? new Set<string>()
        set.add(client.id)
        this.byUser.set(client.userId, set)
        consoleLog('WS 연결', { clientId: client.id, userId: client.userId, total: this.clients.size })
    }

    unregister(clientId: string): void {
        const client = this.clients.get(clientId)
        if (!client) return
        this.clients.delete(clientId)

        const set = this.byUser.get(client.userId)
        set?.delete(clientId)
        // 빈 버킷을 지운다. 남겨두면 접속한 적 있는 사용자 수만큼 맵이 계속 커진다.
        if (set && set.size === 0) this.byUser.delete(client.userId)

        consoleLog('WS 해제', { clientId, total: this.clients.size })
    }

    /**
     * 구독. 역할이 허용하지 않는 토픽은 걸러내고 그 사실을 돌려준다.
     *
     * 거부를 알려주지 않으면 클라이언트는 구독됐다고 믿은 채 아무것도 받지 못하고,
     * 그 상태는 "피드가 죽었다" 와 구분되지 않는다.
     */
    subscribe(clientId: string, topics: string[]): { accepted: string[]; rejected: string[] } {
        const client = this.clients.get(clientId)
        if (!client) return { accepted: [], rejected: topics }

        const accepted: string[] = []
        const rejected: string[] = []
        for (const topic of topics) {
            if (isTopicVisibleToRole(topic, client.role)) {
                client.subscriptions.add(topic)
                accepted.push(topic)
            } else {
                rejected.push(topic)
            }
        }
        return { accepted, rejected }
    }

    /** 특정 사용자의 모든 기기로 전송. 실제 전송된 소켓 수를 돌려준다. */
    sendToUser(userId: string, topic: string, payload: unknown): number {
        const clientIds = this.byUser.get(userId)
        if (!clientIds || clientIds.size === 0) return 0

        const frame = JSON.stringify({ topic, payload, ts: Date.now() })
        let sent = 0
        for (const clientId of clientIds) {
            const client = this.clients.get(clientId)
            if (!client || !client.subscriptions.has(topic)) continue
            // 전송 시점에도 역할을 재확인한다. 세션 중 역할이 바뀌면 즉시 반영되어야 한다.
            if (!isTopicVisibleToRole(topic, client.role)) continue
            if (this.safeSend(client, frame)) sent++
        }
        return sent
    }

    broadcastToTopic(topic: string, payload: unknown): number {
        const frame = JSON.stringify({ topic, payload, ts: Date.now() })
        let sent = 0
        for (const client of this.clients.values()) {
            if (!client.subscriptions.has(topic)) continue
            if (!isTopicVisibleToRole(topic, client.role)) continue
            if (this.safeSend(client, frame)) sent++
        }
        return sent
    }

    connectionCount(): number { return this.clients.size }

    isOnline(userId: string): boolean {
        return (this.byUser.get(userId)?.size ?? 0) > 0
    }

    private safeSend(client: WebSocketClient, frame: string): boolean {
        try {
            client.send(frame)
            return true
        } catch (error) {
            // 죽은 소켓 하나가 루프를 끊으면 안 된다. 나머지 수신자는 여전히 받아야 한다.
            consoleLogDebug('WS 전송 실패 — 연결 정리', {
                clientId: client.id,
                error: error instanceof Error ? error.message : String(error),
            })
            this.unregister(client.id)
            return false
        }
    }
}
