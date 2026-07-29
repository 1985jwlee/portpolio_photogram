// 컨트롤러 기반 클래스.
//
// 컨트롤러는 라우팅·인증 검사·위임만 한다. 레포지토리를 직접 부르지 않는다 —
// 계층 규칙은 Controller → Service → UseCase → Repository 이고, DB import 를 가진 컨트롤러가
// 생기는 순간 같은 비즈니스 규칙이 두 곳에 존재하기 시작한다.

import { Elysia } from 'elysia'
import { container } from 'tsyringe'
import { consoleLog, consoleLogError } from './helper.coremodule.ts'
import { IdGenerator } from './idgenerator.coremodule.ts'

export abstract class BaseController {
    // 규약: 모든 컨트롤러는 `routes()` 를 노출하고, index.ts 가 `.use()` 로 합성한다.
    //
    // abstract 로 선언하지 않는다 — Elysia 는 라우트가 붙을 때마다 반환 제네릭이 달라져서
    // 기반 클래스에 고정 시그니처를 두면 구현체마다 타입이 어긋난다. app 인스턴스를 인자로
    // 받아 변형하는 방식도 같은 이유로 쓰지 않는다.

    /**
     * 요청 계측 + 상관관계 ID 전파를 담은 **플러그인**.
     *
     * 라우트 인스턴스를 받아 변형해 돌려주는 대신 플러그인을 만들어 `.use()` 로 합성한다.
     * Elysia 의 타입은 `.derive()` 마다 제네릭이 달라지므로, 변형 방식은 반환 타입을
     * 고정할 수 없어 호출부마다 타입이 어긋난다.
     *
     * traceId 는 클라이언트가 주지 않으면 여기서 발급되고, 이후 모든 Kafka 이벤트의
     * meta.trace_id 로 흘러간다. 사후에 재구성할 수 없으므로 엣지에서 심어야 한다.
     */
    protected instrument() {
        const idgen = container.resolve(IdGenerator)

        return new Elysia({ name: 'instrument' })
            .derive({ as: 'scoped' }, ({ headers }) => ({
                traceId: headers['x-trace-id'] ?? idgen.next(),
                startedAt: performance.now(),
            }))
            .onAfterHandle({ as: 'scoped' }, ({ request, set, traceId, startedAt, response }) => {
                set.headers['x-trace-id'] = traceId
                const url = new URL(request.url)
                consoleLog('request', {
                    method: request.method,
                    path: url.pathname,
                    code: (response as { code?: number } | undefined)?.code,
                    durationMs: Math.round(performance.now() - startedAt),
                    traceId,
                })
            })
            .onError({ as: 'scoped' }, ({ error, request }) => {
                const url = new URL(request.url)
                consoleLogError('요청 처리 실패', error, { path: url.pathname, method: request.method })
            })
    }
}
