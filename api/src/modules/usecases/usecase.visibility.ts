// 게시물 가시성 판정 — 도메인 인가의 핵심.
//
// UseCase 는 클래스가 아니라 함수 모음이다. 레포지토리를 인자로 받으므로 여러 서비스가
// 같은 규칙을 공유하되 어느 쪽도 소유하지 않는다. UseCase 끼리 import 하지 않는다(순환 참조).
//
// 이 규칙이 한 곳에만 있어야 하는 이유: 피드·프로필·게시물 상세·검색이 각자 판정하면
// 그중 하나가 반드시 느슨해지고, 느슨한 쪽이 비공개 계정 유출 경로가 된다.

import { DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { TVisibility } from '@/configs/types.ts'
import type { FollowRepository } from '@/coremodules/database/postgres.database.ts'

/** 판정 입력. 조회한 행에서 필요한 필드만 뽑아 넘긴다. */
export interface VisibilitySubject {
    authorId: string
    visibility: TVisibility
    authorIsPrivate: boolean
}

/**
 * 요청 스코프 캐시. 피드 20건이 같은 작성자를 여러 번 포함할 때 팔로우 조회 반복을 막는다.
 *
 * 값이 `boolean` 이 아니라 `Promise<boolean>` 인 것이 핵심이다. 피드 필터는 항목들을
 * `Promise.all` 로 동시에 판정하므로, 결과를 캐싱하면 10건이 **전부 캐시 쓰기 전에** 조회를
 * 시작해 캐시가 한 번도 적중하지 않는다(요청 내부의 캐시 스탬피드). 진행 중인 Promise 를
 * 넣어두면 두 번째 호출부터는 같은 조회를 기다린다.
 */
export type FollowCache = Map<string, Promise<boolean>>

/**
 * 열람 가능 여부.
 *
 * 순서가 중요하다. 본인 확인이 가장 먼저다 — 비공개 계정 소유자가 자기 글을 못 보는
 * 상황을 만들지 않기 위해서다.
 */
export async function canViewPost(
    subject: VisibilitySubject,
    viewerId: string | null,
    followRepo: FollowRepository,
    cache?: FollowCache,
): Promise<boolean> {
    // 1. 본인 글은 항상 보인다.
    if (viewerId && viewerId === subject.authorId) return true

    // 2. PRIVATE 은 작성자 외 아무에게도 보이지 않는다. 팔로워도 예외가 아니다.
    if (subject.visibility === 'PRIVATE') return false

    // 3. 비공개 계정이거나 FOLLOWERS 공개면 승인된 팔로우가 필요하다.
    const needsFollow = subject.authorIsPrivate || subject.visibility === 'FOLLOWERS'
    if (!needsFollow) return true

    // 4. 비로그인 사용자는 팔로우 관계를 가질 수 없다.
    if (!viewerId) return false

    return isAcceptedFollower(viewerId, subject.authorId, followRepo, cache)
}

/** 프로필 열람 — 비공개 계정이면 팔로워만 게시물 목록을 본다(프로필 헤더는 항상 공개). */
export async function canViewProfilePosts(
    authorId: string,
    authorIsPrivate: boolean,
    viewerId: string | null,
    followRepo: FollowRepository,
    cache?: FollowCache,
): Promise<boolean> {
    if (!authorIsPrivate) return true
    if (!viewerId) return false
    if (viewerId === authorId) return true
    return isAcceptedFollower(viewerId, authorId, followRepo, cache)
}

async function isAcceptedFollower(
    followerId: string,
    followeeId: string,
    followRepo: FollowRepository,
    cache?: FollowCache,
): Promise<boolean> {
    const cacheKey = `${followerId}:${followeeId}`
    const inFlight = cache?.get(cacheKey)
    if (inFlight !== undefined) return inFlight

    // 조회를 시작하기 *전에* Promise 를 캐시에 넣는다. await 후에 넣으면 그 사이 도착한
    // 동시 호출들이 전부 캐시 미스로 각자 조회를 띄운다.
    const lookup = followRepo.read(followerId, followeeId).then((relation) =>
        // PENDING 은 팔로워가 아니다. 승인 대기 중인 요청을 팔로우로 취급하면 비공개 계정의
        // 게시물이 승인 전에 노출된다.
        relation.code === DBResultCodes.SUCCESS && relation.data?.status === 'ACCEPTED',
    )
    cache?.set(cacheKey, lookup)
    return lookup
}

/**
 * 목록 필터링.
 *
 * 개별 판정을 map 으로 도는 대신 이 함수를 쓴다 — 캐시가 공유되어 같은 작성자에 대한
 * 팔로우 조회가 한 번으로 줄고, 필터가 빠진 경로가 생기지 않는다.
 */
export async function filterViewablePosts<T extends VisibilitySubject>(
    posts: T[],
    viewerId: string | null,
    followRepo: FollowRepository,
): Promise<T[]> {
    const cache: FollowCache = new Map()
    // 판정을 먼저 모으고 인덱스로 매칭한다. Promise.all 결과에서 바로 걸러내면 T 가
    // Awaited<T> 로 넓어져 술어 타입이 성립하지 않는다.
    const verdicts = await Promise.all(
        posts.map((post) => canViewPost(post, viewerId, followRepo, cache)),
    )
    return posts.filter((_, index) => verdicts[index] === true)
}
