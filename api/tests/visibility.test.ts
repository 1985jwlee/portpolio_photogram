// 가시성 판정 — 도메인 인가의 핵심.
//
// 이 표가 틀리면 비공개 계정의 게시물이 새어 나간다. 조합이 많아 눈으로 검토하기 어려우므로
// 전 조합을 테스트로 고정한다.

import { describe, expect, test } from 'bun:test'
import { canViewPost, canViewProfilePosts, filterViewablePosts } from '@/modules/usecases/usecase.visibility.ts'
import { DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { FollowRepository } from '@/coremodules/database/postgres.database.ts'

/** 팔로우 관계만 흉내내는 최소 스텁. 실제 레포지토리는 DB 를 요구한다. */
function fakeFollowRepo(relations: Record<string, 'PENDING' | 'ACCEPTED'>): FollowRepository {
    let readCount = 0
    const repo = {
        read: async (followerId: string, followeeId: string) => {
            readCount++
            const status = relations[`${followerId}->${followeeId}`]
            return status
                ? { code: DBResultCodes.SUCCESS, data: { followerId, followeeId, status, createdAt: new Date() } }
                : { code: DBResultCodes.NOT_FOUND }
        },
        get readCount() { return readCount },
    }
    return repo as unknown as FollowRepository
}

const AUTHOR = 'author-1'
const VIEWER = 'viewer-1'

describe('canViewPost — 공개 계정', () => {
    const publicAuthor = { authorId: AUTHOR, authorIsPrivate: false }

    test('PUBLIC 은 비로그인에게도 보인다', async () => {
        const repo = fakeFollowRepo({})
        expect(await canViewPost({ ...publicAuthor, visibility: 'PUBLIC' }, null, repo)).toBe(true)
    })

    test('FOLLOWERS 는 팔로워에게만 보인다', async () => {
        const follower = fakeFollowRepo({ [`${VIEWER}->${AUTHOR}`]: 'ACCEPTED' })
        const stranger = fakeFollowRepo({})
        expect(await canViewPost({ ...publicAuthor, visibility: 'FOLLOWERS' }, VIEWER, follower)).toBe(true)
        expect(await canViewPost({ ...publicAuthor, visibility: 'FOLLOWERS' }, VIEWER, stranger)).toBe(false)
    })

    test('FOLLOWERS 는 비로그인에게 보이지 않는다', async () => {
        const repo = fakeFollowRepo({})
        expect(await canViewPost({ ...publicAuthor, visibility: 'FOLLOWERS' }, null, repo)).toBe(false)
    })

    test('PRIVATE 은 팔로워에게도 보이지 않는다', async () => {
        // PRIVATE 은 "나만 보기" 다. 팔로워 예외를 두면 FOLLOWERS 와 구분이 사라진다.
        const follower = fakeFollowRepo({ [`${VIEWER}->${AUTHOR}`]: 'ACCEPTED' })
        expect(await canViewPost({ ...publicAuthor, visibility: 'PRIVATE' }, VIEWER, follower)).toBe(false)
    })
})

describe('canViewPost — 비공개 계정', () => {
    const privateAuthor = { authorId: AUTHOR, authorIsPrivate: true }

    test('PUBLIC 게시물이라도 팔로워가 아니면 안 보인다', async () => {
        // 계정 비공개가 게시물 가시성보다 강하다. 이 우선순위가 뒤집히면 비공개 전환이
        // 기존 PUBLIC 게시물에 적용되지 않는다.
        const stranger = fakeFollowRepo({})
        expect(await canViewPost({ ...privateAuthor, visibility: 'PUBLIC' }, VIEWER, stranger)).toBe(false)
    })

    test('승인된 팔로워에게는 보인다', async () => {
        const follower = fakeFollowRepo({ [`${VIEWER}->${AUTHOR}`]: 'ACCEPTED' })
        expect(await canViewPost({ ...privateAuthor, visibility: 'PUBLIC' }, VIEWER, follower)).toBe(true)
    })

    test('PENDING 은 팔로워가 아니다', async () => {
        // 가장 중요한 케이스. 승인 대기를 팔로우로 취급하면 요청만 보내면 볼 수 있게 된다.
        const pending = fakeFollowRepo({ [`${VIEWER}->${AUTHOR}`]: 'PENDING' })
        expect(await canViewPost({ ...privateAuthor, visibility: 'PUBLIC' }, VIEWER, pending)).toBe(false)
    })
})

describe('canViewPost — 본인', () => {
    test('본인 글은 PRIVATE 이어도 보인다', async () => {
        const repo = fakeFollowRepo({})
        expect(await canViewPost(
            { authorId: AUTHOR, visibility: 'PRIVATE', authorIsPrivate: true }, AUTHOR, repo,
        )).toBe(true)
    })

    test('본인 판정은 팔로우 조회보다 먼저 일어난다', async () => {
        const repo = fakeFollowRepo({})
        await canViewPost({ authorId: AUTHOR, visibility: 'PRIVATE', authorIsPrivate: true }, AUTHOR, repo)
        // 자기 글을 보는 데 팔로우 조회가 발생하면 피드 렌더마다 불필요한 왕복이 생긴다.
        expect((repo as unknown as { readCount: number }).readCount).toBe(0)
    })
})

describe('canViewProfilePosts', () => {
    test('공개 계정 프로필은 누구나 본다', async () => {
        expect(await canViewProfilePosts(AUTHOR, false, null, fakeFollowRepo({}))).toBe(true)
    })

    test('비공개 계정은 팔로워만 게시물을 본다', async () => {
        expect(await canViewProfilePosts(AUTHOR, true, VIEWER, fakeFollowRepo({}))).toBe(false)
        expect(await canViewProfilePosts(AUTHOR, true, VIEWER,
            fakeFollowRepo({ [`${VIEWER}->${AUTHOR}`]: 'ACCEPTED' }))).toBe(true)
    })

    test('본인 프로필은 비공개여도 본다', async () => {
        expect(await canViewProfilePosts(AUTHOR, true, AUTHOR, fakeFollowRepo({}))).toBe(true)
    })
})

describe('filterViewablePosts', () => {
    test('볼 수 없는 항목만 제거하고 순서를 유지한다', async () => {
        const repo = fakeFollowRepo({ [`${VIEWER}->a`]: 'ACCEPTED' })
        const posts = [
            { id: '1', authorId: 'a', visibility: 'FOLLOWERS' as const, authorIsPrivate: false },
            { id: '2', authorId: 'b', visibility: 'FOLLOWERS' as const, authorIsPrivate: false },
            { id: '3', authorId: 'c', visibility: 'PUBLIC' as const, authorIsPrivate: false },
        ]
        const result = await filterViewablePosts(posts, VIEWER, repo)
        expect(result.map((p) => p.id)).toEqual(['1', '3'])
    })

    test('같은 작성자를 반복 조회하지 않는다', async () => {
        // 요청 스코프 캐시가 동작하는지 확인. 없으면 피드 20건이 20번의 팔로우 조회가 된다.
        const repo = fakeFollowRepo({ [`${VIEWER}->a`]: 'ACCEPTED' })
        const posts = Array.from({ length: 10 }, (_, i) => ({
            id: String(i), authorId: 'a', visibility: 'FOLLOWERS' as const, authorIsPrivate: false,
        }))
        await filterViewablePosts(posts, VIEWER, repo)
        expect((repo as unknown as { readCount: number }).readCount).toBe(1)
    })
})
