// 웹과 모바일이 공유하는 클라이언트 코어.
//
// 여기 들어오는 것의 기준: **플랫폼 API 에 의존하지 않는 것**. 응답 코드 해석, 도메인 타입,
// 쿼리 키, 재연결 백오프처럼 순수한 규칙만 둔다.
//
// HTTP 클라이언트와 토큰 저장은 여기 없다 — 웹은 HttpOnly 쿠키를, 모바일은 OS 보안
// 저장소를 쓴다. 억지로 추상화하면 두 플랫폼 중 하나에는 맞지 않는 인터페이스가 된다.

export {
    ResponseCodes,
    isSuccess,
    isEmptyResult,
    isAuthFailure,
    isTerminal,
    errorCodeToMessage,
} from './responseCodes'

export {
    USER_ROLES,
    VISIBILITIES,
    MEDIA_VARIANT_KINDS,
    isPostReady,
    pickVariant,
} from './types'

export type {
    UserRole,
    Visibility,
    MediaVariantKind,
    MediaVariant,
    PostAuthor,
    PostMedia,
    PostView,
    CommentView,
    ProfileView,
    CursorPage,
    NotificationView,
} from './types'

export {
    queryKeys,
    invalidationsForLike,
    invalidationsForFollow,
    invalidationsForPostMutation,
} from './queryKeys'

export {
    WS_TOPICS,
    CLIENT_SUBSCRIPTIONS,
    reconnectDelayMs,
    isKnownFrame,
} from './realtime'

export type {
    WsTopic,
    WsFrame,
    WsCommand,
    PostReadyPayload,
    EngagementPayload,
} from './realtime'

/** API 응답 봉투. 모든 엔드포인트가 이 형태를 돌려준다. */
export interface ApiResponse<T = unknown> {
    code: number
    data?: T
}

/**
 * 데이터 훅의 표준 반환 형태.
 *
 * 웹·모바일의 모든 훅이 이 형태를 지킨다. 캐싱 라이브러리가 바뀌어도 컨테이너를 고치지
 * 않아도 되고, 무엇보다 `emptyMessage` 가 있어서 "결과 없음" 과 "실패" 가 화면에서
 * 다르게 그려진다.
 */
export interface UseQueryResult<T> {
    data: T
    loading: boolean
    error: string | null
    /** 질의는 성공했고 결과가 없을 때만 채워진다. 실패 시에는 null 이다. */
    emptyMessage: string | null
    refetch: () => Promise<void>
}
