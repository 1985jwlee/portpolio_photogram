// 홈 타임라인.
//
// 하이브리드 팬아웃이다 (ADR-0002). 일반 계정의 게시물은 작성 시점에 팔로워 타임라인으로
// 밀어 넣고(push), 팔로워가 많은 계정은 밀지 않고 조회 시점에 끌어온다(pull).
//
// 이유: 팔로워 100만 계정이 글 하나를 쓸 때마다 100만 번의 캐시 쓰기가 발생하면 그 한 번의
// 게시가 클러스터를 마비시킨다. 반대로 전부 pull 로 하면 평범한 사용자의 타임라인 조회가
// 매번 팔로잉 전체를 훑는 질의가 된다. 양쪽 다 흔한 경우가 비싸진다.

import { singleton, inject } from 'tsyringe'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult, CursorPage } from '@/dto/dto.common.ts'
import { env } from '@/configs/configs.ts'
import { PostRepository, FollowRepository, UserRepository } from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { PostQueryService, type PostView } from '@/modules/post/post.query.service.ts'
import { consoleLog, emptyArray, encodeCursor, decodeCursor } from '@/coremodules/helper.coremodule.ts'
import type { TPostRow } from '@/configs/pgschema/schema.ts'

@singleton()
export class FeedService {
    constructor(
        @inject(PostRepository) private readonly posts: PostRepository,
        @inject(FollowRepository) private readonly follows: FollowRepository,
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
        @inject(PostQueryService) private readonly postQuery: PostQueryService,
    ) {}

    /**
     * 홈 타임라인 한 페이지.
     *
     * 커서는 밀리초 타임스탬프다. push 경로(Redis sorted set score)와 pull 경로(created_at)가
     * 같은 축을 쓰므로 두 결과를 하나의 순서로 병합할 수 있다.
     */
    async readHome(viewerId: string, cursor: string | undefined, limit: number): Promise<ApiResult<CursorPage<PostView>>> {
        const beforeScore = cursor ? Number(cursor) : null
        if (cursor && Number.isNaN(beforeScore)) return { code: ResponseCodes.INVALID_REQUEST_DATA }

        // limit+1 을 요청해 다음 페이지 존재를 판정한다. 별도 COUNT 는 페이지마다 전체 스캔이다.
        const want = limit + 1

        const [pushed, pulled] = await Promise.all([
            this.readPushed(viewerId, beforeScore, want),
            this.readPulled(viewerId, beforeScore, want),
        ])

        // 두 소스를 시간순으로 병합하고 중복을 제거한다. 팬아웃 임계를 넘나든 계정의 게시물이
        // 양쪽에 모두 있을 수 있다.
        const merged = new Map<string, TPostRow>()
        for (const row of [...pushed, ...pulled]) merged.set(row.id, row)

        const ordered = [...merged.values()]
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
            .slice(0, want)

        const hasMore = ordered.length > limit
        const page = hasMore ? ordered.slice(0, limit) : ordered

        // 가시성 필터는 여기서도 적용한다. 캐시에 남아 있는 게시물이 그 사이 비공개로
        // 바뀌었을 수 있고, 캐시는 그 변경을 모른다.
        const items = await this.postQuery.hydrateVisible(page, viewerId)
        const last = page[page.length - 1]

        return {
            code: ResponseCodes.SUCCESS,
            data: {
                items,
                nextCursor: hasMore && last ? String(last.createdAt.getTime()) : null,
            },
        }
    }

    /**
     * push 경로 — Redis 타임라인 캐시.
     *
     * 캐시 미존재(null)와 빈 결과(빈 배열)를 구분한다. 미존재면 아직 팬아웃이 닿지 않았거나
     * 캐시가 비워진 상태이므로 DB 폴백이 필요하고, 빈 배열이면 정말 볼 게 없는 것이다.
     */
    private async readPushed(viewerId: string, beforeScore: number | null, limit: number): Promise<TPostRow[]> {
        const cachedIds = await this.cache.readTimeline(viewerId, beforeScore, limit)

        if (cachedIds === null) {
            consoleLog('타임라인 캐시 미존재 — DB 폴백', { viewerId })
            return this.readFromDatabase(viewerId, beforeScore, limit, false)
        }
        if (cachedIds.length === 0) return []

        const rows = await this.posts.readByIds(cachedIds)
        if (rows.code !== DBResultCodes.SUCCESS || !rows.data) return []

        // 캐시에는 있으나 DB 에서 사라진 항목(삭제된 게시물)은 자연히 빠진다. 캐시를 즉시
        // 정리하지 않는 이유는 삭제 이벤트가 곧 도착해 정리하기 때문이다.
        return rows.data
    }

    /** pull 경로 — 고팬아웃 계정의 게시물을 조회 시점에 직접 읽는다. */
    private async readPulled(viewerId: string, beforeScore: number | null, limit: number): Promise<TPostRow[]> {
        return this.readFromDatabase(viewerId, beforeScore, limit, true)
    }

    /**
     * DB 직접 조회.
     *
     * highFanoutOnly=true 면 임계를 넘은 계정만, false 면 팔로잉 전체를 본다. 후자는 캐시가
     * 없을 때의 폴백 경로다.
     */
    private async readFromDatabase(
        viewerId: string, beforeScore: number | null, limit: number, highFanoutOnly: boolean,
    ): Promise<TPostRow[]> {
        const followees = await this.follows.readFolloweeIds(viewerId)
        if (followees.code !== DBResultCodes.SUCCESS || emptyArray(followees.data)) return []

        let targetIds = followees.data!
        if (highFanoutOnly) {
            const profiles = await Promise.all(targetIds.map((id) => this.users.readById(id)))
            targetIds = profiles
                .filter((r) => r.code === DBResultCodes.SUCCESS && r.data?.isHighFanout)
                .map((r) => r.data!.id)
        }
        if (targetIds.length === 0) return []

        // 작성자별로 읽고 병합한다. 팔로잉이 많으면 이 부분이 비싸지는데, 그래서 일반 계정은
        // push 경로로 캐시에 미리 밀어두고 여기까지 오지 않게 한다.
        const cursorDate = beforeScore ? new Date(beforeScore) : null
        const perAuthor = await Promise.all(
            targetIds.map((authorId) =>
                this.posts.readByAuthor(authorId, cursorDate ? { createdAt: cursorDate, id: '' } : null, limit),
            ),
        )

        return perAuthor
            .filter((r) => r.code === DBResultCodes.SUCCESS && r.data)
            .flatMap((r) => r.data!)
            .filter((row) => row.status === 'PUBLISHED')
    }

    /**
     * 탐색 탭 — 팔로우와 무관한 공개 게시물.
     *
     * 홈 타임라인과 달리 커서가 (createdAt, id) 복합이다. 전역 최신순은 같은 밀리초에 생성된
     * 게시물이 실제로 발생하므로, 타임스탬프만으로 자르면 페이지 경계에서 누락·중복이 난다.
     * 홈은 사용자 한 명의 팔로잉 범위라 그 충돌 확률이 낮아 단순 커서를 쓴다.
     */
    async readExplore(viewerId: string | null, cursor: string | undefined, limit: number): Promise<ApiResult<CursorPage<PostView>>> {
        const rows = await this.posts.readPublicFeed(decodeCursor(cursor), limit + 1)
        if (rows.code === DBResultCodes.EMPTY) {
            return { code: ResponseCodes.EMPTY_RESULT, data: { items: [], nextCursor: null } }
        }
        if (rows.code !== DBResultCodes.SUCCESS || !rows.data) return { code: ResponseCodes.DATABASE_EXCEPTION }

        const hasMore = rows.data.length > limit
        const page = hasMore ? rows.data.slice(0, limit) : rows.data

        // visibility=PUBLIC 만 읽었지만 가시성 필터를 한 번 더 통과시킨다. 작성자가 계정을
        // 비공개로 전환하면 기존 PUBLIC 게시물도 팔로워에게만 보여야 한다.
        const items = await this.postQuery.hydrateVisible(page, viewerId)
        const last = page[page.length - 1]

        return {
            code: ResponseCodes.SUCCESS,
            data: {
                items,
                nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
            },
        }
    }
}

export const FEED_PAGE_SIZE = env.limits.feedPageSize
