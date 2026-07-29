// 라우트 진입점. 얇게 유지한다 — 구현은 pagecomponents/ 에 있어 라우터 없이 테스트되고,
// 경로를 옮겨도 구현을 건드리지 않는다.

import { Page300Feed } from '@/pagecomponents/Page300Feed'

export default function FeedRoute() {
    return <Page300Feed />
}
