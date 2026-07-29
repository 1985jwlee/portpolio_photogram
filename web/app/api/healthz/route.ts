// 라이브니스. 의존성을 보지 않는다 — api·DB 순단에 web 컨테이너가 재시작되면 장애가 커진다.
//
// BFF 캐치올(`app/api/[...path]`)보다 이 정적 세그먼트가 먼저 매칭되므로, 헬스체크가
// 백엔드로 새어 나가지 않는다.

export const dynamic = 'force-dynamic'

export function GET() {
    return Response.json({ status: 'ok', revision: process.env.GIT_REVISION ?? 'unknown' })
}
