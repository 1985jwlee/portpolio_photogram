'use client'

import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useSignUp, type SignUpInput } from '@/hooks/auth/useSignUp'
import { Present110SignUp } from '@/components/auth/Present110SignUp'

export function Container110SignUp() {
    const router = useRouter()
    const { submit, submitting, error, fieldError, done } = useSignUp()

    const handleSubmit = useCallback((input: SignUpInput) => {
        void submit(input)
    }, [submit])

    const handleGoSignIn = useCallback(() => {
        router.push('/login')
    }, [router])

    return (
        <Present110SignUp
            submitting={submitting}
            error={error}
            fieldError={fieldError}
            done={done}
            onSubmit={handleSubmit}
            onGoSignIn={handleGoSignIn}
        />
    )
}
