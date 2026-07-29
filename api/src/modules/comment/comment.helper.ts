// 댓글 모듈 지역 헬퍼.
//
// 커서 인코딩은 helper.coremodule 의 것을 재수출한다 — 같은 (createdAt, id) 복합 커서를 쓰며,
// 모듈마다 다시 구현하면 인코딩이 갈려서 한쪽 커서를 다른 쪽에 넣었을 때 조용히 첫 페이지로
// 돌아간다.

export { encodeCursor, decodeCursor } from '@/coremodules/helper.coremodule.ts'

/**
 * 알림 미리보기 문자열.
 *
 * 코드포인트가 아니라 문자 단위로 자르면 이모지·한글 조합 문자가 중간에서 깨진다.
 * SNS 댓글은 이모지 비율이 높아 실제로 자주 발생한다.
 */
export function truncateBody(body: string, maxChars: number): string {
    const chars = [...body.replace(/\s+/g, ' ').trim()]
    return chars.length <= maxChars ? chars.join('') : `${chars.slice(0, maxChars).join('')}…`
}
