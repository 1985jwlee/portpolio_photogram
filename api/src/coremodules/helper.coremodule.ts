// 공용 헬퍼.
//
// 로깅은 한 줄 = 하나의 JSON 객체. 자유 텍스트 로그는 수집기에 들어가는 순간 질의가 불가능해지고,
// 네 개 서비스에 걸친 요청을 상관관계로 묶어야 하는 시점에는 이미 필드를 추가할 수 없다.

import { env } from '@/configs/configs.ts'

type Level = 'debug' | 'info' | 'warn' | 'error'
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const MIN: Level = (process.env.LOG_LEVEL as Level | undefined) ?? (env.isProduction ? 'info' : 'debug')

function emit(level: Level, msg: string, fields?: Record<string, unknown>): void {
    if (ORDER[level] < ORDER[MIN]) return
    const line = JSON.stringify({ ts: new Date().toISOString(), level, service: env.serviceName, msg, ...fields })
    if (level === 'error' || level === 'warn') process.stderr.write(line + '\n')
    else process.stdout.write(line + '\n')
}

export function consoleLog(msg: string, fields?: Record<string, unknown>): void { emit('info', msg, fields) }
export function consoleLogDebug(msg: string, fields?: Record<string, unknown>): void { emit('debug', msg, fields) }
export function consoleLogWarning(msg: string, fields?: Record<string, unknown>): void { emit('warn', msg, fields) }

/** 에러는 메시지/스택을 항상 별도 필드로 남긴다. 문자열 보간은 파싱 불가능해진다. */
export function consoleLogError(context: string, error: unknown, fields?: Record<string, unknown>): void {
    const err = error instanceof Error ? error : new Error(String(error))
    emit('error', context, { error: err.message, stack: err.stack, ...fields })
}

/** 빈 결과 판별. `rows.length === 0` 을 각 서비스가 따로 쓰다 null 처리를 빠뜨리는 것을 막는다. */
export function emptyArray<T>(rows: T[] | null | undefined): boolean {
    return !rows || rows.length === 0
}

/** 느린 의존성 하나가 요청을 무한정 붙잡지 못하도록 데드라인을 건다. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${label} 타임아웃 (${ms}ms)`)), ms)
            }),
        ])
    } finally {
        if (timer) clearTimeout(timer)
    }
}

/** 커서 인코딩. 내부 정렬 키(생성시각+id)를 그대로 노출하지 않기 위한 얇은 래핑. */
export function encodeCursor(value: { createdAt: Date; id: string }): string {
    return Buffer.from(`${value.createdAt.toISOString()}|${value.id}`, 'utf8').toString('base64url')
}

export function decodeCursor(cursor: string | undefined): { createdAt: Date; id: string } | null {
    if (!cursor) return null
    try {
        const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|')
        if (!iso || !id) return null
        const createdAt = new Date(iso)
        return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id }
    } catch {
        // 조작된 커서는 400 이 아니라 "첫 페이지" 로 처리한다. 커서는 클라이언트가 보관하는
        // 불투명 값이라 배포 사이에 형식이 바뀌면 정상 사용자도 깨진 값을 보낼 수 있다.
        return null
    }
}
