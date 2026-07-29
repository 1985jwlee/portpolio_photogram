import { redirect } from 'next/navigation'

// 루트는 피드로 보낸다. 로그인 여부 판정은 middleware 가 이미 했으므로 여기서 또 보지 않는다
// — 두 곳에서 판정하면 언젠가 서로 다른 답을 낸다.
export default function RootRoute() {
    redirect('/feed')
}
