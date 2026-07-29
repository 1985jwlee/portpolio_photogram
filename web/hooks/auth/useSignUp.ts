'use client'

// 회원가입.
//
// 가입 성공 후 자동 로그인시키지 않는다. 서버가 가입과 세션 발급을 분리해 두었고,
// 클라이언트가 비밀번호를 들고 있다가 재전송하는 경로를 만들면 그 값이 메모리에
// 남는 구간이 길어진다.

import { useCallback, useState } from 'react'
import { isSuccess, errorCodeToMessage, ResponseCodes } from '@photogram/client-core'
import { apiPost } from '@/utils/api'

export interface SignUpInput {
    email: string
    username: string
    displayName: string
    password: string
}

export interface UseSignUpResult {
    submit: (input: SignUpInput) => Promise<void>
    submitting: boolean
    error: string | null
    /** 어느 입력이 문제인지. 폼에서 해당 필드 옆에 표시한다. */
    fieldError: 'email' | 'username' | 'password' | null
    done: boolean
}

export function useSignUp(): UseSignUpResult {
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [fieldError, setFieldError] = useState<'email' | 'username' | 'password' | null>(null)
    const [done, setDone] = useState(false)

    const submit = useCallback(async (input: SignUpInput) => {
        setSubmitting(true)
        setError(null)
        setFieldError(null)
        try {
            const response = await apiPost<{ userId: string }>('/api/auth/signup', input)

            if (isSuccess(response.code)) {
                setDone(true)
                return
            }

            // 중복은 이메일과 사용자명 둘 다에서 날 수 있다. 서버가 어느 쪽인지 알려주므로
            // 그대로 필드에 붙인다. 통째로 "중복입니다" 만 띄우면 무엇을 고쳐야 할지 모른다.
            if (response.code === ResponseCodes.DUPLICATE_EMAIL) {
                setFieldError('email')
                setError('이미 가입된 이메일입니다.')
                return
            }
            if (response.code === ResponseCodes.DUPLICATE_USERNAME) {
                setFieldError('username')
                setError('이미 사용 중인 사용자명입니다.')
                return
            }
            // 서버는 사용자명 형식·예약어 위반을 INVALID_REQUEST_DATA 로 돌려준다.
            // 비밀번호 규칙은 폼에서 먼저 막으므로 여기 오는 것은 사용자명 쪽이다.
            if (response.code === ResponseCodes.INVALID_REQUEST_DATA) {
                setFieldError('username')
                setError('사용자명은 영소문자·숫자·점·밑줄 3~30자여야 하며 예약어는 쓸 수 없습니다.')
                return
            }
            setError(errorCodeToMessage(response.code))
        } catch {
            setError('네트워크 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')
        } finally {
            setSubmitting(false)
        }
    }, [])

    return { submit, submitting, error, fieldError, done }
}
