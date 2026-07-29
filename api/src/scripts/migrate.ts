// 마이그레이션 단독 실행기.
//
// 평시에는 api 가 기동 시 스스로 적용한다(src/index.ts). 이 스크립트는 그 경로를 쓸 수 없는
// 두 상황을 위해 있다:
//
//   1. 다중 인스턴스 배포. 인스턴스 N 개가 동시에 뜨면 N 개가 동시에 마이그레이션을 시도한다.
//      배포 파이프라인에서 이것을 먼저 한 번 돌리고 앱을 띄우면 그 경합이 사라진다.
//   2. 스키마만 앞서 적용하고 싶을 때. 롤백 계획을 세우려면 애플리케이션 기동과
//      스키마 변경이 분리돼야 한다.
//
// DI 컨테이너를 거치지 않는다. 컨테이너를 세우면 Kafka·Redis 연결까지 딸려 오는데,
// 마이그레이션에는 필요 없고 그것들이 없는 환경(배포 잡)에서 실패 이유만 늘린다.

import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

import { env } from '@/configs/configs.ts'

// max: 1 — 마이그레이션은 순차 실행이다. 풀을 크게 잡을 이유가 없고, 잡이 끝난 뒤
// 남은 커넥션이 종료를 붙잡는 일도 없앤다.
const client = postgres(env.postgres.url, { max: 1, prepare: false, onnotice: () => {} })

try {
    await migrate(drizzle(client), { migrationsFolder: './drizzle' })
    console.log('마이그레이션 적용 완료')
} catch (error) {
    console.error('마이그레이션 실패', error)
    process.exitCode = 1
} finally {
    await client.end({ timeout: 5 })
}
