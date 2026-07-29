'use client'

// Page 계층. 컨테이너를 조합한다. 공통 셸을 쓰지 않는다 — 로그인 화면에는 네비게이션이
// 있으면 안 된다(아직 인증되지 않았다).

import { Container100SignIn } from '@/containers/auth/Container100SignIn'
import '@/styles/auth.css'

export function Page100SignIn() {
    return <Container100SignIn />
}
