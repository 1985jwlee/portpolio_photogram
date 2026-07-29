// 토큰/사용자 입력을 HTML·JS 컨텍스트로 내보낼 때 쓰는 이스케이프.
//
// 이메일 인증 완료 페이지처럼 서버가 토큰을 담은 HTML 을 직접 렌더하는 경로가 존재한다.
// 그 자리에 값을 그대로 보간하면 토큰 자체가 XSS 벡터가 된다 — 컨텍스트(HTML 속성 / JS 문자열)에
// 맞는 이스케이프를 각각 써야 하며, 하나로 뭉뚱그리면 반드시 한쪽이 뚫린다.

const HTML_ENTITIES: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
}

/** HTML 속성 컨텍스트용. `value="..."` 안에 넣을 때 사용. */
export function escapeForHtmlAttr(value: string): string {
    return value.replace(/[&<>"']/g, (c) => HTML_ENTITIES[c] ?? c)
}

/**
 * JS 문자열 리터럴 컨텍스트용.
 *
 * JSON.stringify 로 따옴표·제어문자를 처리한 뒤 두 가지를 추가로 막는다.
 *  - `<` : `</script>` 가 문자열 안에 있어도 브라우저 파서는 태그를 먼저 닫는다. JSON
 *          이스케이프만으로는 스크립트 블록 탈출을 막지 못한다.
 *  - U+2028 / U+2029 : JSON 에서는 합법이지만 JS 소스에서는 줄바꿈으로 해석되어 리터럴을
 *          깨뜨린다. JSON.stringify 는 이 둘을 이스케이프하지 않는다.
 */
export function escapeForJs(value: string): string {
    return JSON.stringify(value)
        .slice(1, -1)
        .replace(/</g, '\\u003c')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
}

/**
 * 토큰을 담은 안전한 HTML 조각 생성.
 *
 * 토큰을 본문에 노출하는 대신 hidden input + 스크립트 변수로만 심고, 두 컨텍스트에 각각 맞는
 * 이스케이프를 적용한다. 호출부가 매번 올바른 함수를 고르도록 두면 언젠가 틀린 쪽을 고른다.
 */
export function getSafeTokenHtml(token: string, fieldName = 'token'): string {
    return [
        `<input type="hidden" id="${escapeForHtmlAttr(fieldName)}" value="${escapeForHtmlAttr(token)}">`,
        `<script>window.__${fieldName} = "${escapeForJs(token)}";</script>`,
    ].join('\n')
}

/** 사용자 입력을 로그·응답에 넣기 전 길이를 제한한다. */
export function truncate(value: string, max: number): string {
    return value.length <= max ? value : `${value.slice(0, max)}…`
}
