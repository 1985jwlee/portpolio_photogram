import Link from 'next/link'

// App Router 의 404. 이 파일이 없으면 Next 가 pages 라우터의 기본 오류 문서로 되돌아가고,
// 정적 생성 단계에서 <Html> import 오류로 빌드가 깨진다.
export default function NotFound() {
    return (
        <main className="pg-notfound">
            <h1>페이지를 찾을 수 없습니다</h1>
            <p>주소가 바뀌었거나 삭제된 페이지입니다.</p>
            <Link href="/feed">홈으로 가기</Link>
        </main>
    )
}
