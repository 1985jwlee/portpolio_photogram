// 요청/응답 스키마 (TypeBox).
//
// 컨트롤러가 이 타입을 직접 참조하므로 런타임 검증과 OpenAPI 문서가 한 정의에서 나온다.
// 두 곳에 나눠 적으면 문서가 조용히 stale 해진다.

import { t } from 'elysia'
import { USER_ROLES } from '@/dto/dto.common.ts'
import { VISIBILITY, MEDIA_VARIANT_KINDS } from '@/configs/types.ts'

function fromValues<T extends readonly string[]>(values: T) {
    return t.Union(values.map((v) => t.Literal(v)) as never)
}

export const TUserRoleEnum = fromValues(USER_ROLES)
export const TVisibilityEnum = fromValues(VISIBILITY)
export const TMediaVariantKindEnum = fromValues(MEDIA_VARIANT_KINDS)

export const TUuid = t.String({ format: 'uuid' })

// ------------------------------------------------------------------- auth

export const TSignUpRequest = t.Object({
    username: t.String({ minLength: 3, maxLength: 30, pattern: '^[a-zA-Z0-9._]+$' }),
    email: t.String({ format: 'email', maxLength: 254 }),
    // 상한도 둔다. 무제한 길이 입력은 Argon2 해싱 비용을 통한 DoS 표면이 된다.
    password: t.String({ minLength: 10, maxLength: 128 }),
    displayName: t.String({ minLength: 1, maxLength: 60 }),
})

export const TSignInRequest = t.Object({
    /** 이메일 또는 사용자명. */
    identity: t.String({ minLength: 3, maxLength: 254 }),
    password: t.String({ minLength: 1, maxLength: 128 }),
})

export const TMfaVerifyRequest = t.Object({
    mfaToken: t.String(),
    otp: t.String({ minLength: 6, maxLength: 8, pattern: '^[0-9]+$' }),
})

export const TChangePasswordRequest = t.Object({
    currentPassword: t.String({ minLength: 1, maxLength: 128 }),
    newPassword: t.String({ minLength: 10, maxLength: 128 }),
})

// ------------------------------------------------------------------- user

export const TPublicProfile = t.Object({
    id: TUuid,
    username: t.String(),
    displayName: t.String(),
    bio: t.Union([t.String(), t.Null()]),
    avatarUrl: t.Union([t.String(), t.Null()]),
    isPrivate: t.Boolean(),
    followerCount: t.Number(),
    followingCount: t.Number(),
    postCount: t.Number(),
})

export const TUpdateProfileRequest = t.Object({
    displayName: t.Optional(t.String({ minLength: 1, maxLength: 60 })),
    bio: t.Optional(t.String({ maxLength: 300 })),
    isPrivate: t.Optional(t.Boolean()),
    avatarUrl: t.Optional(t.String({ maxLength: 512 })),
})

// ------------------------------------------------------------------- post

export const TMediaVariant = t.Object({
    kind: TMediaVariantKindEnum,
    url: t.String(),
    width: t.Number(),
    height: t.Number(),
})

/**
 * 업로드 준비 요청.
 *
 * 서버는 presigned URL 만 발급하고 이미지 바이트는 만지지 않는다. API 가 업로드를 중계하면
 * 대용량 파일이 곧바로 API 인스턴스의 메모리·대역폭 문제가 된다.
 */
export const TPrepareUploadRequest = t.Object({
    files: t.Array(
        t.Object({
            mimeType: t.Union([t.Literal('image/jpeg'), t.Literal('image/png'), t.Literal('image/webp')]),
            bytes: t.Number({ minimum: 1, maximum: 20 * 1024 * 1024 }),
        }),
        { minItems: 1, maxItems: 10 },
    ),
})

export const TCreatePostRequest = t.Object({
    caption: t.Optional(t.String({ maxLength: 2200 })),
    location: t.Optional(t.String({ maxLength: 120 })),
    visibility: t.Optional(TVisibilityEnum),
    /** prepare-upload 가 발급한 mediaId 목록. 배열 순서가 캐러셀 순서다. */
    mediaIds: t.Array(TUuid, { minItems: 1, maxItems: 10 }),
    filterPreset: t.Optional(t.String({ maxLength: 32 })),
})

export const TPostView = t.Object({
    id: TUuid,
    author: t.Object({
        id: TUuid,
        username: t.String(),
        displayName: t.String(),
        avatarUrl: t.Union([t.String(), t.Null()]),
    }),
    caption: t.Union([t.String(), t.Null()]),
    location: t.Union([t.String(), t.Null()]),
    visibility: TVisibilityEnum,
    status: t.String(),
    media: t.Array(t.Object({ mediaId: TUuid, position: t.Number(), variants: t.Array(TMediaVariant) })),
    likeCount: t.Number(),
    commentCount: t.Number(),
    /** 요청자가 좋아요를 눌렀는지. 비로그인 요청에서는 항상 false. */
    likedByMe: t.Boolean(),
    createdAt: t.String(),
})

// ---------------------------------------------------------------- comment

export const TCreateCommentRequest = t.Object({
    body: t.String({ minLength: 1, maxLength: 1000 }),
    parentId: t.Optional(TUuid),
})

// ------------------------------------------------------------ pagination

export const TCursorQuery = t.Object({
    cursor: t.Optional(t.String({ maxLength: 200 })),
    limit: t.Optional(t.Number({ minimum: 1, maximum: 50, default: 20 })),
})
