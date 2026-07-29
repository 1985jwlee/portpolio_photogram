'use client'

// 세션 컨텍스트.
//
// **역할만 들고 토큰은 들지 않는다.** 세션 토큰은 이 코드가 읽을 수 없는 HttpOnly 쿠키이고,
// 그것이 XSS 로부터 안전한 이유다. 여기 넣는 것은 페이지의 어떤 스크립트든 읽을 수 있으므로
// 비밀은 들어올 수 없다.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import type { UserRole } from '@photogram/client-core'
import { apiPost, setUnauthenticatedHandler } from '@/utils/api'

interface AuthState {
    userId: string | null
    role: UserRole | null
    username: string | null
}

interface AuthContextValue extends AuthState {
    signedIn: boolean
    signOut: () => Promise<void>
    setSession: (session: AuthState) => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children, initial }: { children: ReactNode; initial?: AuthState }) {
    const router = useRouter()
    const [state, setState] = useState<AuthState>(
        initial ?? { userId: null, role: null, username: null },
    )

    const signOut = useCallback(async () => {
        await apiPost('/api/auth/signout')
        setState({ userId: null, role: null, username: null })
        router.replace('/login')
    }, [router])

    const setSession = useCallback((session: AuthState) => setState(session), [])

    useEffect(() => {
        // 1회 등록. HTTP 계층이 React 상태를 import 하지 않고도 세션 만료를 알릴 수 있다.
        setUnauthenticatedHandler(() => {
            setState({ userId: null, role: null, username: null })
            router.replace('/login')
        })
    }, [router])

    const value = useMemo<AuthContextValue>(() => ({
        ...state,
        signedIn: state.userId !== null,
        signOut,
        setSession,
    }), [state, signOut, setSession])

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
    const ctx = useContext(AuthContext)
    // 기본값을 돌려주지 않고 던진다. 조용히 null 역할이면 빈 화면이 렌더되고, 그것이
    // 데이터 문제처럼 보여 원인을 찾는 데 오래 걸린다.
    if (!ctx) throw new Error('useAuth 는 <AuthProvider> 안에서만 쓸 수 있다')
    return ctx
}
