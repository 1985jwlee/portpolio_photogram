// 루트 레이아웃.
//
// restoring 동안 라우팅 판단을 미룬다. 이것 없이 첫 렌더에서 미인증으로 보면 앱을 열
// 때마다 로그인 화면이 한 번 번쩍이고 곧바로 피드로 넘어간다.

import { useState } from 'react'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider } from '@/contexts/AuthContext'

export default function RootLayout() {
    const [queryClient] = useState(() => new QueryClient({
        defaultOptions: {
            queries: {
                staleTime: 30_000,
                // 모바일은 앱 복귀 시 새로고침이 자연스럽다. 웹과 달리 탭 전환이 아니라
                // 앱 자체가 오래 백그라운드에 머문 뒤 돌아온다.
                refetchOnMount: true,
            },
            mutations: { retry: false },
        },
    }))

    return (
        <QueryClientProvider client={queryClient}>
            <AuthProvider>
                <StatusBar style="auto" />
                <Stack screenOptions={{ headerShown: false }} />
            </AuthProvider>
        </QueryClientProvider>
    )
}
