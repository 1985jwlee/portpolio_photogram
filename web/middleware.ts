// 엣지 인증 게이트 + CSP 발급.
//
// 라우트 렌더 전에 돈다. 답하는 질문은 하나다 — 세션 쿠키가 있는가.
//
// **권한 검사가 아니다.** 브라우저는 신뢰 경계가 아니고, 누구나 API 를 직접 호출할 수 있다.
// 여기에 역할 규칙을 복제하면 진짜 정책(api 의 authguard)과 동기화해야 할 사본이 하나 더
// 생기고, 그 사본은 언젠가 어긋난다. 여기서 얻는 것은 경험 개선(빈 화면 깜빡임 제거)뿐이다.

import { NextResponse, type NextRequest } from 'next/server'

const AUTH_COOKIE = 'pg_auth'

/**
 * 문서 응답의 CSP.
 *
 * **nginx 가 아니라 여기서 만든다.** App Router 는 서버 렌더 결과를 인라인 `<script>` 로
 * 넘겨 부팅하는데(`self.__next_f.push(...)`), 정적 CSP 로는 그것을 허용할 방법이 없다.
 * `'unsafe-inline'` 을 열면 CSP 의 의미가 사라지고, 열지 않으면 스크립트가 전부 차단돼
 * 하이드레이션이 시작되지 않는다 — 응답은 200 인데 화면은 백지가 된다.
 *
 * 요청마다 nonce 를 새로 만들면 둘 다 피한다. Next 는 요청 헤더의 CSP 에서 nonce 를 읽어
 * 자기가 만드는 모든 script 태그에 붙인다. 공격자가 주입한 스크립트는 그 값을 모른다.
 *
 * `'strict-dynamic'` 은 넣지 않는다. 넣으면 브라우저가 `'self'` 를 무시하므로 nonce 가
 * 붙지 않은 정적 청크까지 전부 nonce 전파에 의존하게 되는데, 얻는 것에 비해 깨질 구석이 많다.
 */
function buildCsp(nonce: string): string {
    return [
        "default-src 'self'",
        // nonce = Next 의 인라인 부트스트랩, 'self' = /_next/static 청크.
        `script-src 'self' 'nonce-${nonce}'`,
        // Next 가 인라인 스타일을 주입한다. 스타일 인젝션은 스크립트 실행보다 위험도가 낮다.
        "style-src 'self' 'unsafe-inline'",
        // blob: 은 업로드 미리보기가 쓴다.
        "img-src 'self' data: blob:",
        // wss: 가 없으면 실시간 연결이 조용히 끊긴다 — 원인을 찾기 어렵다.
        "connect-src 'self' wss:",
        "font-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ].join('; ')
}

/**
 * CSP 를 요청·응답 양쪽에 실어 통과시킨다.
 *
 * 요청 헤더에도 넣는 이유는 Next 가 거기서 nonce 를 읽기 때문이다. 응답에만 넣으면
 * 헤더는 맞는데 script 태그에 nonce 가 붙지 않아 결국 전부 차단된다.
 */
function withCsp(request: NextRequest): NextResponse {
    // 엣지 런타임에는 Buffer 가 없다. btoa 는 있다.
    const nonce = btoa(crypto.randomUUID())
    const csp = buildCsp(nonce)

    const requestHeaders = new Headers(request.headers)
    requestHeaders.set('x-nonce', nonce)
    requestHeaders.set('Content-Security-Policy', csp)

    const response = NextResponse.next({ request: { headers: requestHeaders } })
    response.headers.set('Content-Security-Policy', csp)
    return response
}

/** 세션 없이 접근 가능한 경로. */
const PUBLIC_PREFIXES = ['/login', '/signup', '/api', '/_next', '/assets', '/favicon.ico']

/** 세션이 있으면 오히려 들어가면 안 되는 경로. 로그인한 사용자가 로그인 화면을 볼 이유가 없다. */
const GUEST_ONLY = ['/login', '/signup']

export function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl

    // 쿠키는 HttpOnly 라 존재 여부만 알 수 있다. 내용은 읽지 못하고 검증하지도 않는다 —
    // 만료·변조는 api 가 다음 호출에서 잡는다.
    const hasSession = request.cookies.has(AUTH_COOKIE)

    // 리다이렉트에는 CSP 를 싣지 않는다. 본문이 없어 실행될 스크립트도 없다.
    if (GUEST_ONLY.some((p) => pathname === p)) {
        return hasSession
            ? NextResponse.redirect(new URL('/feed', request.url))
            : withCsp(request)
    }

    if (PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
        return withCsp(request)
    }

    if (!hasSession) {
        const signin = new URL('/login', request.url)
        // 원래 가려던 곳을 남긴다. 로그인 후 홈으로만 보내면 공유 링크로 들어온 사용자가
        // 매번 목적지를 다시 찾아야 한다.
        signin.searchParams.set('next', pathname)
        return NextResponse.redirect(signin)
    }

    return withCsp(request)
}

export const config = {
    // 정적 자산은 미들웨어를 태우지 않는다. 매 요청마다 도는 코드라 대상이 좁을수록 좋다.
    matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
