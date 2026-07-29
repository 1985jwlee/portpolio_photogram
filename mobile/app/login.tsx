// 로그인 (모바일).
//
// 2단계 구조는 웹과 같다. mfaToken 은 컴포넌트 state 에만 둔다 — 보안 저장소에 쓰면
// "비밀번호는 맞았다" 만 증명하는 값이 기기에 남는다.

import { useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useRouter } from 'expo-router'
import { errorCodeToMessage, ResponseCodes } from '@photogram/client-core'
import { useAuth } from '@/contexts/AuthContext'

export default function Login() {
    const router = useRouter()
    const { signIn, completeMfa } = useAuth()

    const [step, setStep] = useState<'credentials' | 'mfa'>('credentials')
    const [identity, setIdentity] = useState('')
    const [password, setPassword] = useState('')
    const [otp, setOtp] = useState('')
    const [mfaToken, setMfaToken] = useState<string | null>(null)
    const [submitting, setSubmitting] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const submitCredentials = async () => {
        setSubmitting(true)
        setError(null)
        try {
            const result = await signIn(identity.trim(), password)
            if (result.ok) {
                router.replace('/(tabs)')
                return
            }
            if (result.mfaToken) {
                setMfaToken(result.mfaToken)
                setStep('mfa')
                // 비밀번호를 계속 들고 있지 않는다. 2단계는 mfaToken 으로만 진행한다.
                setPassword('')
                return
            }
            setError(result.message ?? '로그인에 실패했습니다.')
        } finally {
            setSubmitting(false)
        }
    }

    const submitOtp = async () => {
        if (!mfaToken) return
        setSubmitting(true)
        setError(null)
        try {
            // 세션 저장은 AuthContext 가 담당한다. 여기서 토큰을 직접 만지면 저장 경로가
            // 두 곳이 되고, 한쪽만 고쳐지는 날이 온다.
            const result = await completeMfa(mfaToken, otp.trim())
            if (result.ok) {
                router.replace('/(tabs)')
                return
            }
            if (result.code === ResponseCodes.MFA_LOCKED || result.code === ResponseCodes.JWT_EXPIRED) {
                // 잠기거나 만료되면 처음부터 다시 한다. 죽은 mfaToken 으로 계속 시도해봐야 소용없다.
                setStep('credentials')
                setMfaToken(null)
                setOtp('')
            }
            setError(result.code !== undefined
                ? errorCodeToMessage(result.code)
                : '인증에 실패했습니다.')
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <View style={styles.screen}>
            <Text style={styles.brand}>Photogram</Text>

            {error !== null && <Text style={styles.error}>{error}</Text>}

            {step === 'credentials' ? (
                <>
                    <TextInput
                        style={styles.input}
                        placeholder="이메일 또는 사용자명"
                        value={identity}
                        onChangeText={setIdentity}
                        autoCapitalize="none"
                        autoCorrect={false}
                        textContentType="username"
                    />
                    <TextInput
                        style={styles.input}
                        placeholder="비밀번호"
                        value={password}
                        onChangeText={setPassword}
                        secureTextEntry
                        textContentType="password"
                    />
                    <Pressable style={styles.button} onPress={submitCredentials} disabled={submitting}>
                        {submitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>로그인</Text>}
                    </Pressable>
                </>
            ) : (
                <>
                    <Text style={styles.hint}>인증 앱에 표시된 6자리 코드를 입력해 주세요.</Text>
                    <TextInput
                        style={styles.input}
                        placeholder="인증 코드"
                        value={otp}
                        onChangeText={setOtp}
                        // OTP 전용 키보드. 숫자 타입은 앞자리 0 을 잃는다.
                        keyboardType="number-pad"
                        textContentType="oneTimeCode"
                        maxLength={8}
                        autoFocus
                    />
                    <Pressable style={styles.button} onPress={submitOtp} disabled={submitting}>
                        {submitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>확인</Text>}
                    </Pressable>
                    <Pressable onPress={() => { setStep('credentials'); setMfaToken(null); setOtp('') }}>
                        <Text style={styles.link}>다른 계정으로 로그인</Text>
                    </Pressable>
                </>
            )}
        </View>
    )
}

const styles = StyleSheet.create({
    screen: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
    brand: { fontSize: 32, textAlign: 'center', marginBottom: 24 },
    hint: { color: '#8e8e8e', textAlign: 'center' },
    input: { borderWidth: 1, borderColor: '#dbdbdb', borderRadius: 8, padding: 12 },
    button: { backgroundColor: '#0095f6', borderRadius: 8, padding: 14, alignItems: 'center' },
    buttonText: { color: '#fff', fontWeight: '600' },
    link: { color: '#0095f6', textAlign: 'center', paddingVertical: 8 },
    error: { color: '#ed4956', textAlign: 'center' },
})
