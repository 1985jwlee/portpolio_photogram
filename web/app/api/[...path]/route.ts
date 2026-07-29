// BFF 프록시.
//
// 브라우저는 이 오리진하고만 통신하고, 이 라우트가 api 로 전달한다. 두 가지를 얻는다:
//
//  1. **백엔드 주소가 클라이언트에 노출되지 않는다.** BACKEND_ORIGIN 은 서버 런타임에서
//     읽으며 NEXT_PUBLIC_ 으로 인라인되지 않는다. 같은 빌드가 어느 환경에서도 돌고,
//     내부 호스트명이 번들에 실리지 않는다.
//  2. **쿠키가 1st-party 로 남는다.** 이 오리진에 걸린 HttpOnly 쿠키는 자동 전송되고
//     페이지 스크립트가 읽지 못한다. 크로스 오리진 자격증명 처리도, localStorage 토큰도 없다.
//
// 헤더는 양방향 허용목록으로 거른다. 통째로 전달하면 hop-by-hop 헤더가 새고, 클라이언트가
// 백엔드가 신뢰하는 값을 위조할 수 있다 — 특히 x-forwarded-for.

import { NextResponse, type NextRequest } from 'next/server'

const BACKEND_ORIGIN = process.env.BACKEND_ORIGIN ?? 'http://api:4000'

/** 클라이언트 → 백엔드. 목록에 없는 것은 버린다. */
const REQUEST_ALLOWLIST = new Set([
    'accept',
    'accept-language',
    'content-type',
    'authorization',
    'cookie',
    'x-trace-id',
])

/** 백엔드 → 클라이언트. set-cookie 는 중복될 수 있어 별도로 처리한다. */
const RESPONSE_ALLOWLIST = new Set([
    'content-type',
    'cache-control',
    'x-trace-id',
])

async function proxy(request: NextRequest, path: string[]): Promise<NextResponse> {
    const target = new URL(`/api/${path.join('/')}`, BACKEND_ORIGIN)
    target.search = request.nextUrl.search

    const headers = new Headers()
    for (const [key, value] of request.headers) {
        if (REQUEST_ALLOWLIST.has(key.toLowerCase())) headers.set(key, value)
    }

    // 본문은 스트리밍한다. 버퍼링하면 업로드가 이 프로세스의 메모리에 통째로 올라간다.
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD'

    let upstream: Response
    try {
        upstream = await fetch(target, {
            method: request.method,
            headers,
            body: hasBody ? request.body : undefined,
            // 스트리밍 본문에 런타임이 요구하는 값인데 DOM RequestInit 타입에는 아직 없다.
            duplex: hasBody ? 'half' : undefined,
            redirect: 'manual',
            cache: 'no-store',
        } as RequestInit & { duplex?: string })
    } catch {
        // 백엔드 도달 불가를 다른 응답과 같은 봉투로 돌려준다 — 클라이언트가 처리할
        // 응답 형태를 하나로 유지한다. UPSTREAM_ERROR = 3000.
        return NextResponse.json({ code: 3000 }, { status: 200 })
    }

    const responseHeaders = new Headers()
    for (const [key, value] of upstream.headers) {
        if (RESPONSE_ALLOWLIST.has(key.toLowerCase())) responseHeaders.set(key, value)
    }
    // getSetCookie() 는 다중 Set-Cookie 를 보존한다. Headers.get() 은 하나로 합쳐
    // 형식이 깨진 값을 만든다.
    for (const cookie of upstream.headers.getSetCookie?.() ?? []) {
        responseHeaders.append('set-cookie', cookie)
    }

    return new NextResponse(upstream.body, { status: upstream.status, headers: responseHeaders })
}

type Context = { params: Promise<{ path: string[] }> }

export async function GET(request: NextRequest, ctx: Context) {
    return proxy(request, (await ctx.params).path)
}
export async function POST(request: NextRequest, ctx: Context) {
    return proxy(request, (await ctx.params).path)
}
export async function PUT(request: NextRequest, ctx: Context) {
    return proxy(request, (await ctx.params).path)
}
export async function PATCH(request: NextRequest, ctx: Context) {
    return proxy(request, (await ctx.params).path)
}
export async function DELETE(request: NextRequest, ctx: Context) {
    return proxy(request, (await ctx.params).path)
}
