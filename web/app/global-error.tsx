'use client'

// 루트 레이아웃까지 깨졌을 때의 마지막 방어선. 자체 <html>/<body> 를 그린다 —
// 이 경계가 잡는 오류는 레이아웃이 렌더되지 못한 상황이라 감싸 줄 요소가 없다.
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
    return (
        <html lang="ko">
            <body>
                <main style={{ padding: 24 }}>
                    <h1>문제가 발생했습니다</h1>
                    {/* 오류 내용은 노출하지 않는다. 스택에 내부 경로와 쿼리가 섞여 나온다. */}
                    <p>잠시 후 다시 시도해 주세요.</p>
                    <button type="button" onClick={reset}>다시 시도</button>
                </main>
            </body>
        </html>
    )
}
