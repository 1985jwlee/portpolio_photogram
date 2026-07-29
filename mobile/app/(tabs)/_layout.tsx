// 탭 레이아웃. 로그인 상태에서만 닿는다.

import { Redirect, Tabs } from 'expo-router'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { useAuth } from '@/contexts/AuthContext'

export default function TabsLayout() {
    const { restoring, signedIn } = useAuth()

    if (restoring) {
        return (
            <View style={styles.center}>
                <ActivityIndicator />
            </View>
        )
    }

    // 인증 판정은 여기 한 곳에서만 한다. 탭마다 검사하면 하나를 빠뜨렸을 때
    // 그 화면만 조용히 열린다.
    if (!signedIn) return <Redirect href="/login" />

    return (
        <Tabs screenOptions={{ headerShown: true }}>
            <Tabs.Screen name="index" options={{ title: '홈' }} />
            <Tabs.Screen name="notifications" options={{ title: '알림' }} />
            <Tabs.Screen name="profile" options={{ title: '프로필' }} />
        </Tabs>
    )
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
