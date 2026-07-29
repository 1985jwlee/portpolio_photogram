// Present 계층 — 회원가입.

import { useState, type FormEvent } from 'react'
import { UIAlert, UIButton } from '@/components/ui'

/**
 * 서버 규칙과 같은 값을 둔다(api 의 `TSignUpRequest`). 왕복 전에 같은 판정을 내려 준다.
 *
 * **어긋나면 클라이언트가 느슨한 쪽이 특히 나쁘다.** 여기서 통과시킨 입력을 서버가 거절하면
 * 사용자는 폼에서 아무 잘못도 지적받지 못한 채 일반 오류만 보게 되고, 무엇을 고쳐야 하는지
 * 알 수 없다. 실제로 이 값이 8 이던 동안 9자 비밀번호가 그렇게 실패했다.
 */
const USERNAME_PATTERN = /^[a-z0-9._]{3,30}$/
const MIN_PASSWORD = 10

interface Props {
    submitting: boolean
    error: string | null
    fieldError: 'email' | 'username' | 'password' | null
    done: boolean
    onSubmit: (input: { email: string; username: string; displayName: string; password: string }) => void
    onGoSignIn: () => void
}

export function Present110SignUp({ submitting, error, fieldError, done, onSubmit, onGoSignIn }: Props) {
    const [email, setEmail] = useState('')
    const [username, setUsername] = useState('')
    const [displayName, setDisplayName] = useState('')
    const [password, setPassword] = useState('')
    const [localError, setLocalError] = useState<string | null>(null)

    if (done) {
        return (
            <div className="pg-auth">
                <div className="pg-auth__card">
                    <h1 className="pg-auth__brand">Photogram</h1>
                    <p className="pg-auth__hint">가입이 완료되었습니다. 이제 로그인할 수 있습니다.</p>
                    <UIButton variant="primary" onClick={onGoSignIn}>로그인하기</UIButton>
                </div>
            </div>
        )
    }

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        // 서버와 같은 규칙을 클라이언트에서도 본다. 서버 검증을 대체하는 게 아니라,
        // 확실히 거절될 요청으로 왕복하지 않기 위해서다.
        const normalized = username.trim().toLowerCase()
        if (!USERNAME_PATTERN.test(normalized)) {
            setLocalError('사용자명은 영소문자·숫자·점·밑줄 3~30자여야 합니다.')
            return
        }
        if (password.length < MIN_PASSWORD) {
            setLocalError(`비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.`)
            return
        }
        setLocalError(null)
        onSubmit({
            email: email.trim(),
            username: normalized,
            displayName: displayName.trim() || normalized,
            password,
        })
    }

    return (
        <div className="pg-auth">
            <div className="pg-auth__card">
                <h1 className="pg-auth__brand">Photogram</h1>
                <p className="pg-auth__hint">친구들의 사진과 동영상을 보려면 가입하세요.</p>

                {(localError || error) && <UIAlert tone="error">{localError ?? error}</UIAlert>}

                <form className="pg-auth__form" onSubmit={handleSubmit}>
                    <label className="pg-auth__label" htmlFor="email">이메일</label>
                    <input
                        id="email"
                        className={fieldError === 'email' ? 'pg-auth__input pg-auth__input--invalid' : 'pg-auth__input'}
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        maxLength={254}
                    />

                    <label className="pg-auth__label" htmlFor="username">사용자명</label>
                    <input
                        id="username"
                        className={fieldError === 'username' ? 'pg-auth__input pg-auth__input--invalid' : 'pg-auth__input'}
                        type="text"
                        autoComplete="username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        required
                        maxLength={30}
                    />

                    <label className="pg-auth__label" htmlFor="displayName">이름</label>
                    <input
                        id="displayName"
                        className="pg-auth__input"
                        type="text"
                        autoComplete="name"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        maxLength={50}
                    />

                    <label className="pg-auth__label" htmlFor="new-password">비밀번호</label>
                    <input
                        id="new-password"
                        className={fieldError === 'password' ? 'pg-auth__input pg-auth__input--invalid' : 'pg-auth__input'}
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        minLength={MIN_PASSWORD}
                        maxLength={128}
                    />

                    <UIButton variant="primary" type="submit" loading={submitting}>가입</UIButton>
                    <UIButton variant="ghost" onClick={onGoSignIn}>이미 계정이 있으신가요?</UIButton>
                </form>
            </div>
        </div>
    )
}
