import { Page600Profile } from '@/pagecomponents/Page600Profile'

// URL 파라미터 추출은 라우팅의 일부이므로 Page 계층에서 허용된다.
// 비즈니스 훅 호출은 여전히 Container 의 몫이다.
export default async function ProfileRoute({ params }: { params: Promise<{ username: string }> }) {
    const { username } = await params
    return <Page600Profile username={username} />
}
