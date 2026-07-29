import path from 'node:path'
import type { NextConfig } from 'next'

const config: NextConfig = {
    // 런타임 이미지 없이 도는 서버 번들. BACKEND_ORIGIN 은 여기 나열하지 않는다 —
    // env 에 넣으면 빌드 시점에 인라인되어 이미지가 환경에 묶인다.
    output: 'standalone',
    // 워크스페이스 루트를 명시한다. 추론에 맡기면 standalone 산출 경로가 web/ 기준과
    // 레포 루트 기준 사이에서 갈리고, Dockerfile 의 COPY 경로가 조용히 어긋난다.
    outputFileTracingRoot: path.join(__dirname, '..'),
    reactStrictMode: true,
    poweredByHeader: false,
    async headers() {
        return [{
            source: '/:path*',
            headers: [
                { key: 'X-Content-Type-Options', value: 'nosniff' },
                { key: 'X-Frame-Options', value: 'DENY' },
                { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
            ],
        }]
    },
}

export default config
