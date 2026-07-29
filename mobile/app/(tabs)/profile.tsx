// 내 프로필 탭. 세션의 username 으로 공용 프로필 화면을 연다.

import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { Redirect } from 'expo-router'
import { useAuth } from '@/contexts/AuthContext'
import { ProfileScreen } from '@/components/ProfileScreen'

export default function ProfileTab() {
    const { session } = useAuth()

    // 탭 레이아웃이 이미 인증을 확인했으므로 여기 오는 세션은 있다. username 이 비는 경우만
    // 남는데(세션 조회 실패), 그때는 다시 확립시키는 편이 빈 화면보다 낫다.
    if (!session) return <View style={styles.center}><ActivityIndicator /></View>
    if (!session.username) return <Redirect href="/login" />

    return <ProfileScreen username={session.username} showSignOut />
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
