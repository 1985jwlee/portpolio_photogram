// 응답 코드. api/src/dto/dto.responsecode.ts 미러.
//
// 웹과 모바일이 같은 코드를 쓴다. 클라이언트마다 따로 두면 한쪽이 새 코드를 모른 채
// "알 수 없는 오류" 로 처리하고, 그 화면만 조용히 잘못된 안내를 보여준다.

export enum ResponseCodes {
    SUCCESS = 0,

    // 1000번대 — 인증/인가
    JWT_ERROR = 1000,
    JWT_EXPIRED = 1001,
    FORBIDDEN = 1002,
    MFA_REQUIRED = 1003,
    MFA_INVALID = 1004,
    MFA_LOCKED = 1005,
    NOT_VISIBLE = 1006,

    // 2000번대 — 요청 형식
    INVALID_REQUEST_DATA = 2000,
    RESOURCE_CONFLICT = 2001,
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

export function isSuccess(code: number): boolean {
    return code === ResponseCodes.SUCCESS
}

/**
 * "질의는 성공했고 결과가 없음" — 실패와 구분된다.
 *
 * 훅은 `items.length === 0` 이 아니라 이 판정으로 분기한다. 빈 배열은 실패에서도 나오므로,
 * 둘을 합치면 장애 중에 "아직 게시물이 없어요" 를 보여주게 된다.
 */
export function isEmptyResult(code: number): boolean {
    return code >= ResponseCodes.EMPTY_RESULT && code <= ResponseCodes.DUPLICATE_KEY
}

/** 자동 로그아웃을 트리거하는 구간. FORBIDDEN 은 포함하지 않는다 — 권한 부족은 세션 문제가 아니다. */
export function isAuthFailure(code: number): boolean {
    return code === ResponseCodes.JWT_ERROR || code === ResponseCodes.JWT_EXPIRED
}

/** 재시도해도 결과가 달라지지 않는 오류. 재시도 정책이 이것으로 분기한다. */
export function isTerminal(code: number): boolean {
    return (
        isAuthFailure(code) ||
        code === ResponseCodes.FORBIDDEN ||
        code === ResponseCodes.NOT_VISIBLE ||
        code === ResponseCodes.INVALID_REQUEST_DATA ||
        code === ResponseCodes.NOT_FOUND
    )
}

const MESSAGES: Partial<Record<ResponseCodes, string>> = {
    [ResponseCodes.JWT_ERROR]: '세션이 만료되었습니다. 다시 로그인해 주세요.',
    [ResponseCodes.JWT_EXPIRED]: '세션이 만료되었습니다. 다시 로그인해 주세요.',
    [ResponseCodes.FORBIDDEN]: '권한이 없습니다.',
    // 비공개 계정과 삭제된 게시물을 다르게 안내한다. 하나로 합치면 사용자가 팔로우 요청을
    // 보내면 되는 상황인지, 아예 사라진 것인지 알 수 없다.
    [ResponseCodes.NOT_VISIBLE]: '비공개 계정입니다. 팔로우 요청 후 볼 수 있습니다.',
    [ResponseCodes.NOT_FOUND]: '삭제되었거나 존재하지 않습니다.',
    [ResponseCodes.MFA_INVALID]: '인증 코드가 올바르지 않습니다.',
    [ResponseCodes.MFA_LOCKED]: '인증 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.',
    [ResponseCodes.INVALID_REQUEST_DATA]: '입력값을 다시 확인해 주세요.',
    [ResponseCodes.RESOURCE_CONFLICT]: '이미 처리 중입니다.',
    [ResponseCodes.RATE_LIMITED]: '요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.',
    [ResponseCodes.PAYLOAD_TOO_LARGE]: '파일이 너무 큽니다.',
    [ResponseCodes.DUPLICATE_KEY]: '이미 사용 중인 값입니다.',
    [ResponseCodes.DUPLICATE_EMAIL]: '이미 가입된 이메일입니다.',
    [ResponseCodes.DUPLICATE_USERNAME]: '이미 사용 중인 사용자명입니다.',
    [ResponseCodes.UPSTREAM_ERROR]: '서버에 연결할 수 없습니다.',
    [ResponseCodes.UPSTREAM_TIMEOUT]: '응답이 지연되고 있습니다. 다시 시도해 주세요.',
    [ResponseCodes.STORAGE_ERROR]: '파일 업로드에 실패했습니다.',
    [ResponseCodes.DATABASE_EXCEPTION]: '데이터를 불러오지 못했습니다.',
    [ResponseCodes.INTERNAL_ERROR]: '알 수 없는 오류가 발생했습니다.',
}

export function errorCodeToMessage(code: number, fallback = '문제가 발생했습니다.'): string {
    return MESSAGES[code as ResponseCodes] ?? fallback
}
