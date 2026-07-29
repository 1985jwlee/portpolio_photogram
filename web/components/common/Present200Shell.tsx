// 공통 레이아웃 (화면 200).
//
// ❌ API 호출 금지, ❌ 커스텀 훅 사용 금지.
// 헤더·네비게이션은 여기서만 그린다. 개별 페이지가 직접 import 하면 페이지마다 조금씩
// 다른 헤더가 생기고, 그 차이는 아무도 의도하지 않은 것이다.

import type { ReactNode } from 'react'
import Link from 'next/link'

interface Props {
    title: string
    /** 미읽음 알림 수. 0 이면 배지를 그리지 않는다. */
    unreadCount: number
    children: ReactNode
}

export function Present200Shell({ title, unreadCount, children }: Props) {
    return (
        <div className="pg-shell">
            <header className="pg-shell__header">
                <Link className="pg-shell__brand" href="/feed">Photogram</Link>
                <h1 className="pg-shell__title">{title}</h1>
            </header>

            {/* 랜드마크로 감싼다. 스크린리더 사용자가 네비게이션을 건너뛰고 본문으로 갈 수 있다. */}
            <main className="pg-shell__main" id="main">
                {children}
            </main>

            <nav className="pg-shell__nav" aria-label="주요 메뉴">
                <Link href="/feed">홈</Link>
                <Link href="/explore">탐색</Link>
                <Link href="/notifications">
                    알림
                    {unreadCount > 0 && (
                        // 숫자만 두면 스크린리더가 "알림 3" 으로 읽어 무슨 3인지 알 수 없다.
                        <span className="pg-shell__badge">
                            <span aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>
                            <span className="pg-sr-only">읽지 않은 알림 {unreadCount}개</span>
                        </span>
                    )}
                </Link>
            </nav>
        </div>
    )
}
