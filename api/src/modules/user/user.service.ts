// 프로필 조회 + 팔로우 명령.
//
// 팔로우는 쓰기지만 별도 command 서비스로 쪼개지 않았다. CQS 분리는 읽기/쓰기의 관심사가
// 실제로 충돌할 때(게시물처럼 아웃박스·팬아웃·상태 전이가 얽힐 때) 값을 하는데,
// 팔로우는 그 정도 복잡도가 아니다. 규칙을 위한 분리는 파일만 늘린다.

import { singleton, inject } from 'tsyringe'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult } from '@/dto/dto.common.ts'
import { TOPICS } from '@/configs/kafka.topics.ts'
import {
    PostgresConnect, UserRepository, FollowRepository, OutboxRepository,
} from '@/coremodules/database/postgres.database.ts'
import { IdGenerator } from '@/coremodules/idgenerator.coremodule.ts'
import { EventCodec } from '@/coremodules/messagequeue/event.codec.ts'
import { toOutboxPayload } from '@/coremodules/messagequeue/outbox.relay.coremodule.ts'
import { toPublicProfile, type PublicProfile } from '@/modules/auth/account.service.ts'
import { followUser, unfollowUser, acceptFollowRequest, readRelation } from '@/modules/usecases/usecase.social.ts'
import { consoleLog } from '@/coremodules/helper.coremodule.ts'

export interface ProfileView extends PublicProfile {
    relation: { following: boolean; requested: boolean; followsYou: boolean }
    /** 게시물 그리드를 볼 수 있는지. 비공개 계정 + 미팔로우면 false. */
    canViewPosts: boolean
    isSelf: boolean
}

export interface IUserService {
    getProfile(username: string, viewerId: string | null): Promise<ApiResult<ProfileView>>
    follow(followerId: string, username: string, traceId: string): Promise<ApiResult<{ status: string }>>
    unfollow(followerId: string, username: string, traceId: string): Promise<ApiResult<never>>
    acceptRequest(ownerId: string, followerUsername: string, traceId: string): Promise<ApiResult<never>>
}

@singleton()
export class UserService implements IUserService {
    constructor(
        @inject(PostgresConnect) private readonly conn: PostgresConnect,
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(FollowRepository) private readonly follows: FollowRepository,
        @inject(OutboxRepository) private readonly outbox: OutboxRepository,
        @inject(IdGenerator) private readonly idgen: IdGenerator,
        @inject(EventCodec) private readonly codec: EventCodec,
    ) {}

    async getProfile(username: string, viewerId: string | null): Promise<ApiResult<ProfileView>> {
        const found = await this.users.readByUsername(username)
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.NOT_FOUND }

        const relation = await readRelation(viewerId, found.data.id, this.follows)
        const isSelf = viewerId === found.data.id

        return {
            code: ResponseCodes.SUCCESS,
            data: {
                // 프로필 헤더 자체는 비공개 계정도 공개한다. 인스타그램과 같은 동작이며,
                // 그래야 팔로우 요청을 보낼 대상을 찾을 수 있다. 가려지는 것은 게시물이다.
                ...toPublicProfile(found.data),
                relation,
                canViewPosts: isSelf || !found.data.isPrivate || relation.following,
                isSelf,
            },
        }
    }

    async follow(followerId: string, username: string, traceId: string): Promise<ApiResult<{ status: string }>> {
        const target = await this.users.readByUsername(username)
        if (target.code !== DBResultCodes.SUCCESS || !target.data) return { code: ResponseCodes.NOT_FOUND }

        const outcome = await followUser(followerId, target.data.id, this.follows, this.users)

        switch (outcome.kind) {
            case 'SELF': return { code: ResponseCodes.INVALID_REQUEST_DATA }
            case 'NOT_FOUND': return { code: ResponseCodes.NOT_FOUND }
            case 'FAILED': return { code: ResponseCodes.DATABASE_EXCEPTION }
            case 'ALREADY':
                // 이미 같은 상태다. 이벤트를 다시 내면 알림이 중복되고 피드가 재백필된다.
                return { code: ResponseCodes.SUCCESS, data: { status: outcome.status } }
            case 'CREATED':
                await this.emitFollowEvent(followerId, target.data.id, outcome.status, traceId)
                consoleLog('팔로우', { followerId, followeeId: target.data.id, status: outcome.status })
                return { code: ResponseCodes.SUCCESS, data: { status: outcome.status } }
        }
    }

    async unfollow(followerId: string, username: string, traceId: string): Promise<ApiResult<never>> {
        const target = await this.users.readByUsername(username)
        if (target.code !== DBResultCodes.SUCCESS || !target.data) return { code: ResponseCodes.NOT_FOUND }

        const outcome = await unfollowUser(followerId, target.data.id, this.follows, this.users)
        if (outcome.kind === 'FAILED') return { code: ResponseCodes.DATABASE_EXCEPTION }
        // 관계가 없었으면 성공으로 돌려준다. 언팔로우는 멱등해야 하고, "팔로우 안 하고 있었음"
        // 은 클라이언트가 처리할 오류가 아니다.
        if (outcome.kind === 'ABSENT') return { code: ResponseCodes.SUCCESS }

        // ACCEPTED 였던 관계만 피드에서 걷어낸다. PENDING 은 애초에 타임라인에 들어간 적이 없다.
        if (outcome.wasAccepted) {
            await this.emitUnfollowEvent(followerId, target.data.id, traceId)
        }
        return { code: ResponseCodes.SUCCESS }
    }

    /** 팔로우 요청 승인. 승인 시점에 SOCIAL_FOLLOWED(ACCEPTED) 가 나가 피드가 백필된다. */
    async acceptRequest(ownerId: string, followerUsername: string, traceId: string): Promise<ApiResult<never>> {
        const follower = await this.users.readByUsername(followerUsername)
        if (follower.code !== DBResultCodes.SUCCESS || !follower.data) return { code: ResponseCodes.NOT_FOUND }

        const outcome = await acceptFollowRequest(follower.data.id, ownerId, this.follows, this.users)
        if (outcome.kind === 'FAILED') return { code: ResponseCodes.DATABASE_EXCEPTION }
        if (outcome.kind === 'NOT_FOUND') return { code: ResponseCodes.NOT_FOUND }
        if (outcome.kind === 'CREATED') {
            await this.emitFollowEvent(follower.data.id, ownerId, 'ACCEPTED', traceId)
        }
        return { code: ResponseCodes.SUCCESS }
    }

    private async emitFollowEvent(followerId: string, followeeId: string, status: string, traceId: string): Promise<void> {
        const envelope = this.codec.build('SOCIAL_FOLLOWED', {
            followerId,
            followeeId,
            // PENDING(1) / ACCEPTED(2). feed-service 는 ACCEPTED 에서만 백필해야 한다.
            status: status === 'ACCEPTED' ? 2 : 1,
        }, traceId)

        await this.conn.transaction(async (tx) => {
            await this.outbox.append(tx, {
                id: this.idgen.next(),
                topic: TOPICS.SOCIAL_FOLLOWED,
                partitionKey: followeeId,
                payload: toOutboxPayload(envelope),
            })
        })
    }

    private async emitUnfollowEvent(followerId: string, followeeId: string, traceId: string): Promise<void> {
        const envelope = this.codec.build('SOCIAL_UNFOLLOWED', { followerId, followeeId }, traceId)
        await this.conn.transaction(async (tx) => {
            await this.outbox.append(tx, {
                id: this.idgen.next(),
                topic: TOPICS.SOCIAL_UNFOLLOWED,
                partitionKey: followeeId,
                payload: toOutboxPayload(envelope),
            })
        })
    }
}
