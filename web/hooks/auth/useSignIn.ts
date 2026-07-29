'use client'

// 로그인 2단계.
//
// mfaToken 은 컴포넌트 상태에만 둔다. localStorage 에 넣지 않는 이유: 1회용이고 수명이
// 짧은데, 영속화하면 탈취된 값이 재사용 가능한 창만 넓어진다.

import { useCallback, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { isSuccess, errorCodeToMessage, ResponseCodes, type UserRole } from '@photogram/client-core'
import { apiPost } from '@/utils/api'
import { useAuth } from '@/contexts/AuthContext'

type Step = 'credentials' | 'mfa'

interface SignInResponse {
    mfaRequired: boolean
    mfaToken?: string
    userId?: string
    role?: UserRole
}

export interface UseSignInResult {
    step: Step
    submitting: boolean
    error: string | null
    submitCredentials: (identity: string, password: string) => Promise<void>
    submitOtp: (otp: string) => Promise<void>
    reset: () => void
}

export function useSignIn(): UseSignInResult {
    const router = useRouter()
    const searchParams = useSearchParams()
    const { setSession } = useAuth()

    const [step, setStep] = useState<Step>('credentials')
    const [mfaToken, setMfaToken] = useState<string | null>(null)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)

    // 미들웨어가 남긴 원래 목적지. 없으면 홈으로.
    const redirectTo = searchParams.get('next') ?? '/feed'

    const submitCredentials = useCallback(async (identity: string, password: string) => {
        setSubmitting(true)
        setError(null)
        try {
            const response = await apiPost<SignInResponse>('/api/auth/signin', { identity, password })

            if (!isSuccess(response.code) || !response.data) {
                // 정지 계정은 다르게 안내한다. "비밀번호가 틀렸다" 로 뭉치면 사용자가
                // 비밀번호를 계속 다시 입력한다.
                setError(response.code === ResponseCodes.FORBIDDEN
                    ? '이용이 제한된 계정입니다. 고객센터로 문의해 주세요.'
                    : '아이디 또는 비밀번호가 올바르지 않습니다.')
                return
            }

            if (response.data.mfaRequired) {
                setMfaToken(response.data.mfaToken ?? null)
                setStep('mfa')
                return
            }

            // MFA 가 없으면 이미 세션 쿠키가 설정돼 있다.
            if (response.data.userId && response.data.role) {
                setSession({ userId: response.data.userId, role: response.data.role, username: null })
            }
            router.replace(redirectTo)
        } finally {
            setSubmitting(false)
        }
    }, [router, redirectTo, setSession])

    const submitOtp = useCallback(async (otp: string) => {
        if (!mfaToken) {
            // 토큰이 5분 만에 만료된다. 사용자가 자리를 비운 사이 넘어갈 수 있다.
            setError('인증 단계가 만료되었습니다. 다시 로그인해 주세요.')
            setStep('credentials')
            return
        }

        setSubmitting(true)
        setError(null)
        try {
            const response = await apiPost<{ userId: string; role: UserRole }>(
                '/api/auth/mfa/verify', { mfaToken, otp },
            )

            if (!isSuccess(response.code) || !response.data) {
                setError(errorCodeToMessage(response.code, '인증 코드가 올바르지 않습니다.'))
                return
            }

            setSession({ userId: response.data.userId, role: response.data.role, username: null })
            setMfaToken(null)
            router.replace(redirectTo)
        } finally {
            setSubmitting(false)
        }
    }, [mfaToken, router, redirectTo, setSession])

    const reset = useCallback(() => {
        setStep('credentials')
        setMfaToken(null)
        setError(null)
    }, [])

    return { step, submitting, error, submitCredentials, submitOtp, reset }
}
