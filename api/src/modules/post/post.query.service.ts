// 게시물 조회 측 (CQS).
//
// 조회 경로의 관심사는 두 가지다: N+1 제거와 가시성 필터. 둘 다 목록 단위로 처리해야 한다 —
// 항목마다 개별 판정하면 질의가 항목 수만큼 늘고, 필터가 빠진 경로가 생긴다.

import { singleton, inject } from 'tsyringe'
import { ResponseCodes, DBResultCodes } from '@/dto/dto.responsecode.ts'
import type { ApiResult, CursorPage } from '@/dto/dto.common.ts'
import type { MediaVariant, TVisibility } from '@/configs/types.ts'
import {
    PostRepository, PostMediaRepository, UserRepository, LikeRepository, FollowRepository,
} from '@/coremodules/database/postgres.database.ts'
import { RedisCacheManager } from '@/coremodules/database/redis.database.ts'
import { canViewPost, canViewProfilePosts, filterViewablePosts } from '@/modules/usecases/usecase.visibility.ts'
import { encodeCursor, decodeCursor, emptyArray } from '@/coremodules/helper.coremodule.ts'
import type { TPostRow } from '@/configs/pgschema/schema.ts'

export interface PostView {
    id: string
    author: { id: string; username: string; displayName: string; avatarUrl: string | null }
    caption: string | null
    location: string | null
    visibility: TVisibility
    status: string
    media: Array<{ mediaId: string; position: number; variants: MediaVariant[] }>
    likeCount: number
    commentCount: number
    likedByMe: boolean
    createdAt: string
}

export interface IPostQueryService {
    getById(postId: string, viewerId: string | null): Promise<ApiResult<PostView>>
    listByAuthor(username: string, viewerId: string | null, cursor: string | undefined, limit: number): Promise<ApiResult<CursorPage<PostView>>>
    hydrate(posts: TPostRow[], viewerId: string | null): Promise<PostView[]>
}

@singleton()
export class PostQueryService implements IPostQueryService {
    constructor(
        @inject(PostRepository) private readonly posts: PostRepository,
        @inject(PostMediaRepository) private readonly media: PostMediaRepository,
        @inject(UserRepository) private readonly users: UserRepository,
        @inject(LikeRepository) private readonly likes: LikeRepository,
        @inject(FollowRepository) private readonly follows: FollowRepository,
        @inject(RedisCacheManager) private readonly cache: RedisCacheManager,
    ) {}

    async getById(postId: string, viewerId: string | null): Promise<ApiResult<PostView>> {
        const found = await this.posts.readById(postId)
        if (found.code === DBResultCodes.NOT_FOUND) return { code: ResponseCodes.NOT_FOUND }
        if (found.code !== DBResultCodes.SUCCESS || !found.data) return { code: ResponseCodes.DATABASE_EXCEPTION }

        const author = await this.users.readById(found.data.authorId)
        if (author.code !== DBResultCodes.SUCCESS || !author.data) return { code: ResponseCodes.NOT_FOUND }

        const visible = await canViewPost(
            { authorId: found.data.authorId, visibility: found.data.visibility, authorIsPrivate: author.data.isPrivate },
            viewerId,
            this.follows,
        )
        // NOT_FOUND 가 아니라 NOT_VISIBLE 로 구분해 돌려준다. 프론트가 "비공개 계정입니다"
        // 와 "삭제된 게시물입니다" 를 다르게 보여줄 수 있어야 한다.
        if (!visible) return { code: ResponseCodes.NOT_VISIBLE }

        const views = await this.hydrate([found.data], viewerId)
        const view = views[0]
        return view ? { code: ResponseCodes.SUCCESS, data: view } : { code: ResponseCodes.NOT_FOUND }
    }

    async listByAuthor(
        username: string, viewerId: string | null, cursor: string | undefined, limit: number,
    ): Promise<ApiResult<CursorPage<PostView>>> {
        const author = await this.users.readByUsername(username)
        if (author.code !== DBResultCodes.SUCCESS || !author.data) return { code: ResponseCodes.NOT_FOUND }

        const allowed = await canViewProfilePosts(author.data.id, author.data.isPrivate, viewerId, this.follows)
        if (!allowed) return { code: ResponseCodes.NOT_VISIBLE }

        const rows = await this.posts.readByAuthor(author.data.id, decodeCursor(cursor), limit + 1)
        if (rows.code === DBResultCodes.EMPTY) {
            return { code: ResponseCodes.EMPTY_RESULT, data: { items: [], nextCursor: null } }
        }
        if (rows.code !== DBResultCodes.SUCCESS || !rows.data) return { code: ResponseCodes.DATABASE_EXCEPTION }

        // limit+1 을 읽어 다음 페이지 존재를 판정한다. 별도 COUNT 질의는 매 페이지마다
        // 전체 스캔을 추가한다.
        const hasMore = rows.data.length > limit
        const page = hasMore ? rows.data.slice(0, limit) : rows.data
        const items = await this.hydrate(page, viewerId)
        const last = page[page.length - 1]

        return {
            code: ResponseCodes.SUCCESS,
            data: {
                items,
                nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null,
            },
        }
    }

    /**
     * 목록 → 표시 모델.
     *
     * 작성자·미디어·좋아요 여부를 각각 **한 번의 IN 질의**로 모은다. 게시물마다 조회하면
     * 20건짜리 피드가 61번의 왕복이 된다.
     */
    async hydrate(posts: TPostRow[], viewerId: string | null): Promise<PostView[]> {
        if (emptyArray(posts)) return []

        const postIds = posts.map((p) => p.id)
        const authorIds = [...new Set(posts.map((p) => p.authorId))]

        const [mediaRows, likedIds, authorRows] = await Promise.all([
            this.media.readByPostIds(postIds),
            viewerId ? this.likes.readLikedPostIds(viewerId, postIds) : Promise.resolve({ code: DBResultCodes.EMPTY, data: [] as string[] }),
            Promise.all(authorIds.map((id) => this.users.readById(id))),
        ])

        const authorById = new Map(
            authorRows
                .filter((r) => r.code === DBResultCodes.SUCCESS && r.data)
                .map((r) => [r.data!.id, r.data!]),
        )

        const mediaByPost = new Map<string, Array<{ mediaId: string; position: number; variants: MediaVariant[] }>>()
        for (const row of mediaRows.data ?? []) {
            const list = mediaByPost.get(row.postId) ?? []
            list.push({ mediaId: row.mediaId, position: row.position, variants: row.variants ?? [] })
            mediaByPost.set(row.postId, list)
        }

        const likedSet = new Set(likedIds.data ?? [])

        const views: PostView[] = []
        for (const post of posts) {
            const author = authorById.get(post.authorId)
            if (!author) continue   // 작성자 탈퇴 등 — 조용히 제외한다

            // 카운터는 캐시 우선, 없으면 행 값. 캐시는 가속기이지 정본이 아니므로
            // 비어 있어도 정확성이 아니라 지연만 손해 본다.
            const cached = await this.cache.readPostCounters(post.id)

            views.push({
                id: post.id,
                author: {
                    id: author.id,
                    username: author.username,
                    displayName: author.displayName,
                    avatarUrl: author.avatarUrl,
                },
                caption: post.caption,
                location: post.location,
                visibility: post.visibility,
                status: post.status,
                media: (mediaByPost.get(post.id) ?? []).sort((a, b) => a.position - b.position),
                likeCount: cached?.like ?? post.likeCount,
                commentCount: cached?.comment ?? post.commentCount,
                likedByMe: likedSet.has(post.id),
                createdAt: post.createdAt.toISOString(),
            })
        }
        return views
    }

    /** 피드 서비스가 쓰는 진입점 — 가시성 필터까지 적용한다. */
    async hydrateVisible(posts: TPostRow[], viewerId: string | null): Promise<PostView[]> {
        const authorIds = [...new Set(posts.map((p) => p.authorId))]
        const authors = await Promise.all(authorIds.map((id) => this.users.readById(id)))
        const privacyById = new Map(
            authors.filter((r) => r.data).map((r) => [r.data!.id, r.data!.isPrivate]),
        )

        const subjects = posts.map((p) => ({
            ...p,
            authorIsPrivate: privacyById.get(p.authorId) ?? false,
        }))
        const allowed = await filterViewablePosts(subjects, viewerId, this.follows)
        return this.hydrate(allowed, viewerId)
    }
}
