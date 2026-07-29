// 세션 컨텍스트 (모바일).
//
// 웹과 구조는 같지만 두 가지가 다르다:
//   1. 부팅 시 보안 저장소에서 세션을 복원한다. 웹은 쿠키가 자동으로 실려 오므로 복원
//      단계가 없다.
//   2. 그래서 `restoring` 상태가 존재한다. 이것 없이 첫 렌더에서 미인증으로 판단하면
//      앱을 열 때마다 로그인 화면이 한 번 번쩍인다.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useRouter } from 'expo-router'
import { isSuccess, type UserRole } from '@photogram/client-core'
import { apiGet, apiPost, setSessionLostHandler } from '@/utils/api'
import { clearSession, readAccessToken, saveSession } from '@/utils/tokenStore'

interface Session {
    userId: string
    role: UserRole
    username: string
}

interface AuthContextValue {
    session: Session | null
    /** 보안 저장소를 읽는 중. true 인 동안은 인증 여부를 판단하지 않는다. */
    restoring: boolean
    signedIn: boolean
    signIn: (identity: string, password: string) => Promise<{ ok: boolean; mfaToken?: string; message?: string }>
    /** 2단계 완료. 세션 저장 경로를 signIn 과 한 곳에 둔다. */
    completeMfa: (mfaToken: string, otp: string) => Promise<{ ok: boolean; code?: number }>
    signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

interface SignInResponse {
    mfaRequired: boolean
    mfaToken?: string
    authToken?: string
    refreshToken?: string
    userId?: string
    role?: UserRole
}

export function AuthProvider({ children }: { children: ReactNode }) {
    const router = useRouter()
    const [session, setSession] = useState<Session | null>(null)
    const [restoring, setRestoring] = useState(true)

    // 부팅 시 1회 복원. 토큰이 있으면 그것으로 프로필을 확인해 세션을 채운다.
    useEffect(() => {
        let cancelled = false

        void (async () => {
            try {
                const token = await readAccessToken()
                if (!token) return

                // 읽기이므로 GET. POST 로 두면 재시도·캐싱 의미가 어긋난다.
                const response = await apiGet<Session>('/api/auth/session')
                if (!cancelled && isSuccess(response.code) && response.data) {
                    setSession(response.data)
                }
            } finally {
                // 실패해도 restoring 은 반드시 끝낸다. 여기서 빠지면 앱이 영원히
                // 스플래시에 머문다.
                if (!cancelled) setRestoring(false)
            }
        })()

        return () => { cancelled = true }
    }, [])

    useEffect(() => {
        setSessionLostHandler(() => {
            setSession(null)
            router.replace('/login')
        })
    }, [router])

    /**
     * 세션 확립.
     *
     * signIn 과 completeMfa 가 같은 절차를 밟는다. 저장 경로가 두 곳이면 한쪽만 고쳐지는
     * 날이 오고, 그때 생기는 버그는 "가끔 로그인이 안 풀린다" 로만 보인다.
     */
    const establish = useCallback(async (data: SignInResponse) => {
        const { authToken, refreshToken, userId, role } = data
        if (!authToken || !refreshToken || !userId || !role) return false

        await saveSession(authToken, refreshToken)

        // 로그인 응답에는 username 이 없다. 저장 직후 세션을 조회해 채운다 — 빈 문자열로
        // 두면 프로필 화면이 자기 계정을 못 찾는다.
        const profile = await apiGet<Session>('/api/auth/session')
        setSession(isSuccess(profile.code) && profile.data
            ? profile.data
            : { userId, role, username: '' })
        return true
    }, [])

    const signIn = useCallback(async (identity: string, password: string) => {
        const response = await apiPost<SignInResponse>('/api/auth/signin', { identity, password })

        if (!isSuccess(response.code) || !response.data) {
            return { ok: false, message: '아이디 또는 비밀번호가 올바르지 않습니다.' }
        }

        // 2단계가 남았으면 세션을 만들지 않는다. mfaToken 은 "비밀번호는 맞았다" 만
        // 증명하며 업무 엔드포인트를 인가하지 않는다.
        if (response.data.mfaRequired) {
            return { ok: false, mfaToken: response.data.mfaToken }
        }

        return { ok: await establish(response.data) }
    }, [establish])

    const completeMfa = useCallback(async (mfaToken: string, otp: string) => {
        const response = await apiPost<SignInResponse>('/api/auth/mfa/verify', { mfaToken, otp })
        if (!isSuccess(response.code) || !response.data) return { ok: false, code: response.code }
        return { ok: await establish(response.data), code: response.code }
    }, [establish])

    const signOut = useCallback(async () => {
        // 서버 호출이 실패해도 로컬 세션은 지운다. 네트워크가 없다고 로그아웃이 안 되면
        // 기기를 빌려준 사용자가 빠져나갈 방법이 없다.
        await apiPost('/api/auth/signout').catch(() => undefined)
        await clearSession()
        setSession(null)
        router.replace('/login')
    }, [router])

    const value = useMemo<AuthContextValue>(() => ({
        session,
        restoring,
        signedIn: session !== null,
        signIn,
        completeMfa,
        signOut,
    }), [session, restoring, signIn, completeMfa, signOut])

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
    const ctx = useContext(AuthContext)
    if (!ctx) throw new Error('useAuth 는 <AuthProvider> 안에서만 쓸 수 있다')
    return ctx
}
