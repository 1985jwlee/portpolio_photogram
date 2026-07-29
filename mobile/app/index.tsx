// 진입 게이트.
//
// restoring 이 끝날 때까지 어느 쪽으로도 보내지 않는다. 이것 없이 첫 렌더에서 판단하면
// 앱을 열 때마다 로그인 화면이 번쩍이고 곧바로 피드로 넘어간다.

import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { Redirect } from 'expo-router'
import { useAuth } from '@/contexts/AuthContext'

export default function Index() {
    const { restoring, signedIn } = useAuth()

    if (restoring) {
        return (
            <View style={styles.center}>
                <ActivityIndicator />
            </View>
        )
    }

    return <Redirect href={signedIn ? '/(tabs)' : '/login'} />
}

const styles = StyleSheet.create({
    center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
