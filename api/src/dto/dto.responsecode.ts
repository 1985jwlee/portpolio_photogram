// 애플리케이션 응답 코드.
//
// 모든 핸들러/서비스/유스케이스는 `{ code, data? }` 를 반환한다. HTTP status 는 거칠게 유지하고
// (처리된 결과는 200) 세부 사유는 이 enum 이 전달한다. "조회 결과 없음" 과 "DB 장애" 가 클라이언트
// 입장에서 똑같은 빈 응답으로 보이지 않게 하려는 것이 핵심 목적이다.

export enum ResponseCodes {
    SUCCESS = 0,

    // 1000번대 — 인증/인가
    JWT_ERROR = 1000,
    JWT_EXPIRED = 1001,
    FORBIDDEN = 1002,
    MFA_REQUIRED = 1003,
    MFA_INVALID = 1004,
    MFA_LOCKED = 1005,
    /** 비공개 계정 등 도메인 가시성 규칙에 의한 차단. FORBIDDEN 과 분리해 UI 문구를 다르게 준다. */
    NOT_VISIBLE = 1006,

    // 2000번대 — 요청 형식
    INVALID_REQUEST_DATA = 2000,
    RESOURCE_CONFLICT = 2001,
    // 가입 충돌은 어느 필드인지 알려준다. 하나로 뭉치면 클라이언트가 "중복입니다" 밖에
    // 못 띄우고, 사용자는 이메일과 사용자명 중 무엇을 고쳐야 할지 알 수 없다.
    DUPLICATE_EMAIL = 2004,
    DUPLICATE_USERNAME = 2005,
    RATE_LIMITED = 2002,
    PAYLOAD_TOO_LARGE = 2003,

    // 3000번대 — 외부 의존
    UPSTREAM_ERROR = 3000,
    UPSTREAM_TIMEOUT = 3001,
    MESSAGE_PUBLISH_FAILED = 3002,
    STORAGE_ERROR = 3003,

    // 11000번대 — 영속 계층
    DATABASE_EXCEPTION = 11000,
    EMPTY_RESULT = 11010,
    NOT_FOUND = 11011,
    DUPLICATE_KEY = 11012,

    INTERNAL_ERROR = 90000,
}

/** 레포지토리 계층 내부 결과 코드. Service/UseCase 가 ResponseCodes 로 매핑하며 외부로 새지 않는다. */
export enum DBResultCodes {
    SUCCESS = 0,
    EMPTY = 1,
    NOT_FOUND = 2,
    DUPLICATE = 3,
    FAILURE = 4,
}

/** DBResultCodes → ResponseCodes 정본 매핑. 서비스마다 다르게 번역하는 것을 막는다. */
export function mapDbResult(code: DBResultCodes): ResponseCodes {
    switch (code) {
        case DBResultCodes.SUCCESS: return ResponseCodes.SUCCESS
        case DBResultCodes.EMPTY: return ResponseCodes.EMPTY_RESULT
        case DBResultCodes.NOT_FOUND: return ResponseCodes.NOT_FOUND
        case DBResultCodes.DUPLICATE: return ResponseCodes.DUPLICATE_KEY
        case DBResultCodes.FAILURE: return ResponseCodes.DATABASE_EXCEPTION
    }
}

export function isEmptyResult(code: number): boolean {
    return code >= ResponseCodes.EMPTY_RESULT && code <= ResponseCodes.DUPLICATE_KEY
}

/** 프론트 axios 인터셉터가 자동 로그아웃을 트리거하는 구간. */
export function isAuthFailure(code: number): boolean {
    return code === ResponseCodes.JWT_ERROR || code === ResponseCodes.JWT_EXPIRED
}
