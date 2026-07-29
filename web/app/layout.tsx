import type { Metadata } from 'next'
import { ClientProviders } from './ClientProviders'
import './globals.css'

export const metadata: Metadata = {
    title: 'Photogram',
    description: '사진 공유 SNS',
}

/**
 * 전 라우트를 요청 시점 렌더로 고정한다.
 *
 * CSP nonce 때문이다. 미들웨어가 요청마다 nonce 를 만들어도, 빌드 시점에 미리 렌더된
 * HTML 은 그 값을 알 수 없다 — Next 는 정적 페이지의 script 태그에 nonce 를 붙이지 못하고,
 * 그러면 App Router 의 인라인 부트스트랩이 CSP 에 차단되어 **화면이 백지가 된다**.
 * 응답은 200 이고 자산도 전부 200 이라 서버 쪽에서는 정상으로 보인다.
 *
 * 잃는 것이 거의 없다. 이 앱의 화면은 인증 상태에 따라 클라이언트에서 그려지므로
 * (서버 HTML 은 어차피 빈 껍데기다) 정적 프리렌더가 아껴주던 일이 원래 없었다.
 */
export const dynamic = 'force-dynamic'

// globals.css 를 import 하는 유일한 곳. 화면별 스타일은 styles/*.css 에 두고 그 화면이
// import 한다 — 한 화면의 규칙이 다른 화면으로 새지 않게 한다.
export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="ko">
            <body>
                <ClientProviders>{children}</ClientProviders>
            </body>
        </html>
    )
}
