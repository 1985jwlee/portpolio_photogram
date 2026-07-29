// 팔로우 관계 규칙.
//
// 비공개 계정 여부에 따라 팔로우가 즉시 성립(ACCEPTED)하거나 승인 대기(PENDING)로 갈린다.
// 이 분기가 한 곳에 있어야 하는 이유: 팔로우 생성 경로가 여러 개(직접 팔로우, 요청 수락,
// 추천에서 팔로우)로 늘어나는데 그중 하나라도 PENDING 을 빠뜨리면 비공개 계정이 공개된다.

import { DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { TFollowStatus } from '@/configs/types.ts'
import type { FollowRepository, UserRepository } from '@/coremodules/database/postgres.database.ts'

export type FollowOutcome =
    | { kind: 'CREATED'; status: TFollowStatus }
    | { kind: 'ALREADY'; status: TFollowStatus }
    | { kind: 'SELF' }
    | { kind: 'NOT_FOUND' }
    | { kind: 'FAILED' }

/**
 * 팔로우 성립.
 *
 * 반환값이 유니온인 이유는 호출부가 네 갈래로 다르게 행동해야 하기 때문이다 — 이벤트 발행
 * 여부, 카운터 증가 여부, 응답 코드가 각각 다르다. boolean 으로 뭉치면 "이미 팔로우 중"
 * 상태에서 카운터가 또 올라간다.
 */
export async function followUser(
    followerId: string,
    followeeId: string,
    followRepo: FollowRepository,
    userRepo: UserRepository,
): Promise<FollowOutcome> {
    if (followerId === followeeId) return { kind: 'SELF' }

    const target = await userRepo.readById(followeeId)
    if (target.code !== DBResultCodes.SUCCESS || !target.data) return { kind: 'NOT_FOUND' }

    // 비공개 계정은 승인 대기로 들어간다. 이 한 줄이 비공개 계정 정책의 전부이며,
    // 이후 가시성 판정(usecase.visibility)은 ACCEPTED 만 팔로워로 인정한다.
    const status: TFollowStatus = target.data.isPrivate ? 'PENDING' : 'ACCEPTED'

    const created = await followRepo.create(followerId, followeeId, status)
    if (created.code !== DBResultCodes.SUCCESS) return { kind: 'FAILED' }

    // onConflictDoNothing 이 0행을 돌려주면 이미 존재하는 관계다. 사전 SELECT 없이
    // 멱등성이 확보되고, 두 요청이 동시에 들어와도 한쪽만 CREATED 를 받는다.
    if (!created.data?.created) return { kind: 'ALREADY', status }

    // 카운터는 ACCEPTED 일 때만 올린다. PENDING 을 팔로워로 세면 비공개 계정 프로필의
    // 팔로워 수가 승인 전부터 늘어나 정보가 샌다.
    if (status === 'ACCEPTED') {
        await Promise.all([
            userRepo.bumpCounter(followeeId, 'followerCount', 1),
            userRepo.bumpCounter(followerId, 'followingCount', 1),
        ])
    }

    return { kind: 'CREATED', status }
}

export type UnfollowOutcome =
    | { kind: 'REMOVED'; wasAccepted: boolean }
    | { kind: 'ABSENT' }
    | { kind: 'FAILED' }

export async function unfollowUser(
    followerId: string,
    followeeId: string,
    followRepo: FollowRepository,
    userRepo: UserRepository,
): Promise<UnfollowOutcome> {
    // 삭제 전에 상태를 읽는다. PENDING 이었다면 카운터를 올린 적이 없으므로 내려서도 안 된다.
    const existing = await followRepo.read(followerId, followeeId)
    const wasAccepted = existing.code === DBResultCodes.SUCCESS && existing.data?.status === 'ACCEPTED'

    const removed = await followRepo.remove(followerId, followeeId)
    if (removed.code !== DBResultCodes.SUCCESS) return { kind: 'FAILED' }
    if (!removed.data?.removed) return { kind: 'ABSENT' }

    if (wasAccepted) {
        await Promise.all([
            userRepo.bumpCounter(followeeId, 'followerCount', -1),
            userRepo.bumpCounter(followerId, 'followingCount', -1),
        ])
    }

    return { kind: 'REMOVED', wasAccepted }
}

/** 팔로우 요청 승인 — 비공개 계정 소유자만 호출한다. */
export async function acceptFollowRequest(
    followerId: string,
    followeeId: string,
    followRepo: FollowRepository,
    userRepo: UserRepository,
): Promise<FollowOutcome> {
    const existing = await followRepo.read(followerId, followeeId)
    if (existing.code !== DBResultCodes.SUCCESS || !existing.data) return { kind: 'NOT_FOUND' }
    if (existing.data.status === 'ACCEPTED') return { kind: 'ALREADY', status: 'ACCEPTED' }

    // create 는 onConflictDoNothing 이라 승인에 쓸 수 없다. 상태 전이는 명시적으로 한다.
    const promoted = await followRepo.create(followerId, followeeId, 'ACCEPTED')
    if (promoted.code !== DBResultCodes.SUCCESS) return { kind: 'FAILED' }

    await Promise.all([
        userRepo.bumpCounter(followeeId, 'followerCount', 1),
        userRepo.bumpCounter(followerId, 'followingCount', 1),
    ])

    return { kind: 'CREATED', status: 'ACCEPTED' }
}

/**
 * 팔로우 관계 요약. 프로필 화면이 버튼 상태를 결정하는 데 쓴다.
 *
 * 세 값이 필요하다: 내가 팔로우하는가 / 승인 대기인가 / 상대가 나를 팔로우하는가.
 * 앞의 둘을 합치면 "팔로잉" 과 "요청됨" 을 구분할 수 없다.
 */
export async function readRelation(
    viewerId: string | null,
    targetId: string,
    followRepo: FollowRepository,
): Promise<{ following: boolean; requested: boolean; followsYou: boolean }> {
    if (!viewerId || viewerId === targetId) {
        return { following: false, requested: false, followsYou: false }
    }

    const [outbound, inbound] = await Promise.all([
        followRepo.read(viewerId, targetId),
        followRepo.read(targetId, viewerId),
    ])

    const outboundStatus = outbound.code === DBResultCodes.SUCCESS ? outbound.data?.status : undefined
    return {
        following: outboundStatus === 'ACCEPTED',
        requested: outboundStatus === 'PENDING',
        followsYou: inbound.code === DBResultCodes.SUCCESS && inbound.data?.status === 'ACCEPTED',
    }
}
