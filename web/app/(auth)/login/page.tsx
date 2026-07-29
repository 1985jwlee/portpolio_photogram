import { Suspense } from 'react'
import { Page100SignIn } from '@/pagecomponents/Page100SignIn'

// useSearchParams 는 Suspense 경계를 요구한다. 없으면 라우트 전체가 정적 렌더링에서 빠진다.
export default function LoginRoute() {
    return (
        <Suspense fallback={null}>
            <Page100SignIn />
        </Suspense>
    )
}
