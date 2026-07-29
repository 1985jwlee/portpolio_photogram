// 토큰 분리 — MFA 우회 방지의 핵심.
//
// authToken 과 mfaToken 이 섞이면 1단계만 통과한 클라이언트가 업무 엔드포인트를 호출할 수
// 있다. 방어선이 두 겹(kind 클레임 + 별도 서명키)이므로 둘 다 검증한다.

import { describe, expect, test } from 'bun:test'
import {
    issueAuthToken, issueMfaToken, verifyAuthToken, verifyMfaToken,
    authCookieOptions, refreshCookieOptions,
} from '@/utils/jwt.util.ts'
import { escapeForHtmlAttr, escapeForJs, getSafeTokenHtml } from '@/utils/escape.util.ts'
import { encodeCursor, decodeCursor } from '@/coremodules/helper.coremodule.ts'
import { truncateBody } from '@/modules/comment/comment.helper.ts'

const USER = '0192f3c1-0000-7000-8000-000000000001'
const JTI = 'session-1'

describe('토큰 종류 분리', () => {
    test('authToken 은 정상 검증된다', async () => {
        const token = await issueAuthToken({ userId: USER, role: 'USER', jti: JTI })
        const result = await verifyAuthToken(token)
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.claims.sub).toBe(USER)
            expect(result.claims.role).toBe('USER')
            expect(result.claims.kind).toBe('auth')
        }
    })

    test('mfaToken 을 authToken 자리에 넣으면 거부된다', async () => {
        // 이 테스트가 깨지면 MFA 가 우회된다. 서명키가 다르므로 kind 검사에 닿기도 전에
        // 서명 검증에서 걸린다.
        const mfa = await issueMfaToken({ userId: USER, jti: JTI })
        const result = await verifyAuthToken(mfa)
        expect(result.ok).toBe(false)
    })

    test('authToken 을 mfaToken 자리에 넣어도 거부된다', async () => {
        const auth = await issueAuthToken({ userId: USER, role: 'USER', jti: JTI })
        const result = await verifyMfaToken(auth)
        expect(result.ok).toBe(false)
    })

    test('변조된 토큰은 거부된다', async () => {
        const token = await issueAuthToken({ userId: USER, role: 'USER', jti: JTI })
        const tampered = `${token.slice(0, -4)}AAAA`
        const result = await verifyAuthToken(tampered)
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.reason).toBe('invalid')
    })

    test('mfaToken 은 jti 를 실어 1회용 소각이 가능하다', async () => {
        const token = await issueMfaToken({ userId: USER, jti: JTI })
        const result = await verifyMfaToken(token)
        expect(result.ok).toBe(true)
        // jti 가 없으면 서버가 "이미 쓴 토큰" 을 구분할 수 없어 만료까지 재사용된다.
        if (result.ok) expect(result.claims.jti).toBe(JTI)
    })
})

describe('세션 쿠키', () => {
    test('authToken 쿠키는 HttpOnly 다', async () => {
        // 본문으로 내려가면 페이지 스크립트가 읽을 수 있고, XSS 한 번이면 유출된다.
        expect(authCookieOptions().httpOnly).toBe(true)
    })

    test('리프레시 쿠키는 갱신 경로로 path 가 좁혀진다', () => {
        // 모든 요청에 리프레시 토큰이 실려 나가면 노출 표면이 불필요하게 넓어진다.
        expect(refreshCookieOptions(3600).path).toBe('/api/auth')
        expect(authCookieOptions().path).toBe('/')
    })
})

describe('출력 이스케이프', () => {
    test('HTML 속성 컨텍스트', () => {
        expect(escapeForHtmlAttr('" onerror="alert(1)')).not.toContain('"')
        expect(escapeForHtmlAttr('<img>')).toBe('&lt;img&gt;')
    })

    test('JS 문자열 컨텍스트에서 스크립트 탈출을 막는다', () => {
        // JSON 이스케이프만으로는 `</script>` 를 막지 못한다 — 브라우저 파서가 태그를 먼저 닫는다.
        expect(escapeForJs('</script>')).not.toContain('</script>')
        expect(escapeForJs('</script>')).toContain('\\u003c')
    })

    test('U+2028 은 JS 리터럴을 깨므로 이스케이프한다', () => {
        expect(escapeForJs('a b')).toBe('a\\u2028b')
        expect(escapeForJs('a b')).toBe('a\\u2029b')
    })

    test('토큰 HTML 은 두 컨텍스트에 각각 맞는 이스케이프를 적용한다', () => {
        const html = getSafeTokenHtml('"><script>alert(1)</script>')
        expect(html).not.toContain('<script>alert(1)</script>')
        expect(html).toContain('&quot;')
    })
})

describe('커서', () => {
    test('왕복이 값을 보존한다', () => {
        const createdAt = new Date('2026-07-28T05:11:03.412Z')
        const id = '0192f3c1-0000-7000-8000-00000000000a'
        const decoded = decodeCursor(encodeCursor({ createdAt, id }))
        expect(decoded?.id).toBe(id)
        expect(decoded?.createdAt.toISOString()).toBe(createdAt.toISOString())
    })

    test('조작된 커서는 오류가 아니라 첫 페이지로 처리한다', () => {
        // 커서 형식은 배포 사이에 바뀔 수 있고, 그때 정상 사용자도 옛 값을 보낸다.
        // 400 으로 끊으면 앱이 깨지고, null 이면 목록 처음으로 돌아갈 뿐이다.
        expect(decodeCursor('!!!not-base64!!!')).toBeNull()
        expect(decodeCursor(undefined)).toBeNull()
        expect(decodeCursor(Buffer.from('garbage', 'utf8').toString('base64url'))).toBeNull()
    })
})

describe('알림 미리보기 절단', () => {
    test('한도 이하는 그대로 둔다', () => {
        expect(truncateBody('짧은 댓글', 20)).toBe('짧은 댓글')
    })

    test('연속 공백을 정규화한다', () => {
        expect(truncateBody('a   \n  b', 20)).toBe('a b')
    })

    test('이모지를 중간에서 깨뜨리지 않는다', () => {
        // 문자 단위로 자르면 서로게이트 쌍이 반쪽만 남아 깨진 글자가 알림에 뜬다.
        const emoji = '👩‍💻👨‍👩‍👧‍👦🎉🎉🎉'
        const result = truncateBody(emoji, 3)
        expect([...result].length).toBeLessThanOrEqual(4) // 3 + 말줄임표
        expect(result.endsWith('…')).toBe(true)
    })
})
