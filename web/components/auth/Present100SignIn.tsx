// Present 계층 — 로그인.
//
// ❌ API 호출 금지, ❌ 커스텀 훅 사용 금지.
//
// 입력 상태는 여기서 관리한다. 컨트롤드 입력의 로컬 state 는 UI 관심사이고, 이것까지
// 컨테이너로 올리면 키 입력마다 컨테이너가 리렌더된다.

import { useState, type FormEvent } from 'react'
import { UIAlert, UIButton } from '@/components/ui'

interface Props {
    step: 'credentials' | 'mfa'
    submitting: boolean
    error: string | null
    onSubmitCredentials: (identity: string, password: string) => void
    onSubmitOtp: (otp: string) => void
    onReset: () => void
    onGoSignUp: () => void
}

export function Present100SignIn({
    step, submitting, error, onSubmitCredentials, onSubmitOtp, onReset, onGoSignUp,
}: Props) {
    const [identity, setIdentity] = useState('')
    const [password, setPassword] = useState('')
    const [otp, setOtp] = useState('')

    const handleCredentials = (event: FormEvent) => {
        event.preventDefault()
        onSubmitCredentials(identity.trim(), password)
    }

    const handleOtp = (event: FormEvent) => {
        event.preventDefault()
        onSubmitOtp(otp.trim())
    }

    return (
        <div className="pg-auth">
            <div className="pg-auth__card">
                <h1 className="pg-auth__brand">Photogram</h1>

                {error && <UIAlert tone="error">{error}</UIAlert>}

                {step === 'credentials' ? (
                    <form className="pg-auth__form" onSubmit={handleCredentials}>
                        <label className="pg-auth__label" htmlFor="identity">이메일 또는 사용자명</label>
                        <input
                            id="identity"
                            className="pg-auth__input"
                            // 이메일과 사용자명 둘 다 받으므로 type=email 로 두면 브라우저가
                            // 사용자명 입력을 거부한다.
                            type="text"
                            autoComplete="username"
                            value={identity}
                            onChange={(e) => setIdentity(e.target.value)}
                            required
                            maxLength={254}
                        />

                        <label className="pg-auth__label" htmlFor="password">비밀번호</label>
                        <input
                            id="password"
                            className="pg-auth__input"
                            type="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                            maxLength={128}
                        />

                        <UIButton variant="primary" type="submit" loading={submitting}>
                            로그인
                        </UIButton>

                        {/*
                          가입 진입점. 이것이 없으면 /signup 은 라우트로만 존재하고 URL 을
                          직접 치지 않는 한 도달할 수 없다 — 신규 사용자에게는 서비스에
                          들어올 방법이 없다는 뜻이다.

                          MFA 단계에는 두지 않는다. 이미 계정을 특정한 뒤라 가입은 맥락에
                          맞지 않고, 그 자리는 '다른 계정으로 로그인' 이 차지한다.
                        */}
                        <UIButton variant="ghost" onClick={onGoSignUp}>
                            계정이 없으신가요? 가입하기
                        </UIButton>
                    </form>
                ) : (
                    <form className="pg-auth__form" onSubmit={handleOtp}>
                        <p className="pg-auth__hint">인증 앱에 표시된 6자리 코드를 입력해 주세요.</p>

                        <label className="pg-auth__label" htmlFor="otp">인증 코드</label>
                        <input
                            id="otp"
                            className="pg-auth__input pg-auth__input--otp"
                            // inputMode 로 모바일에서 숫자 키패드가 뜬다. type=number 는
                            // 앞자리 0 을 잃고 스피너가 붙어 OTP 에 맞지 않는다.
                            inputMode="numeric"
                            pattern="[0-9]*"
                            autoComplete="one-time-code"
                            value={otp}
                            onChange={(e) => setOtp(e.target.value)}
                            required
                            minLength={6}
                            maxLength={8}
                            autoFocus
                        />

                        <UIButton variant="primary" type="submit" loading={submitting}>
                            확인
                        </UIButton>
                        <UIButton variant="ghost" onClick={onReset}>
                            다른 계정으로 로그인
                        </UIButton>
                    </form>
                )}
            </div>
        </div>
    )
}
