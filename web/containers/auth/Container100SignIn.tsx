'use client'

// Container 계층. 훅을 호출하고 Present 하나만 반환한다.

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useSignIn } from '@/hooks/auth/useSignIn'
import { Present100SignIn } from '@/components/auth/Present100SignIn'

export function Container100SignIn() {
    const router = useRouter()
    const { step, submitting, error, submitCredentials, submitOtp, reset } = useSignIn()

    // 가입 화면의 반대 방향과 같은 방식으로 옮긴다(Container110SignUp 의 handleGoSignIn).
    const handleGoSignUp = useCallback(() => {
        router.push('/signup')
    }, [router])

    return (
        <Present100SignIn
            step={step}
            submitting={submitting}
            error={error}
            onSubmitCredentials={(identity, password) => void submitCredentials(identity, password)}
            onSubmitOtp={(otp) => void submitOtp(otp)}
            onReset={reset}
            onGoSignUp={handleGoSignUp}
        />
    )
}
