'use client'

// Page 계층.
//
// 컨테이너를 조합한다. API 호출도 비즈니스 훅도 쓰지 않는다.
// `pagecomponents/` 에 두는 이유: Next.js 가 `pages/` 를 레거시 라우터 예약어로 쓴다.

import { Container300Feed } from '@/containers/feed/Container300Feed'
import { Container200Shell } from '@/containers/common/Container200Shell'

export function Page300Feed() {
    return (
        <Container200Shell title="홈">
            <Container300Feed />
        </Container200Shell>
    )
}
