'use client'

// 클라이언트 경계.
//
// 여기 아래는 전부 클라이언트 렌더, 위는 서버 컴포넌트다. 경계를 한 파일에 두면 어디가
// 경계인지 분명해진다 — 'use client' 를 트리 곳곳에 흩뿌리면 의도치 않게 앱 절반이
// 클라이언트로 넘어간다.

import { useState, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider } from '@/contexts/AuthContext'

export function ClientProviders({ children }: { children: ReactNode }) {
    // 모듈 스코프가 아니라 state 로 만든다. 모듈 레벨 클라이언트는 SSR 에서 요청 간에
    // 공유되어 한 사용자의 캐시가 다른 사용자의 렌더에 샌다.
    const [queryClient] = useState(() => new QueryClient({
        defaultOptions: {
            queries: { staleTime: 30_000, refetchOnWindowFocus: false },
            // 뮤테이션은 자동 재시도하지 않는다. 좋아요·게시가 라이브러리 판단으로
            // 재전송되면 사용자가 의도하지 않은 중복이 생긴다.
            mutations: { retry: false },
        },
    }))

    return (
        <QueryClientProvider client={queryClient}>
            <AuthProvider>{children}</AuthProvider>
        </QueryClientProvider>
    )
}
