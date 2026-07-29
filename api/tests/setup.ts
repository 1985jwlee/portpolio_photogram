// 테스트 부트스트랩.
//
// configs.ts 는 import 시점에 필수 환경변수를 검증하므로, 그것을 import 하는 어떤 모듈보다
// 먼저 값이 채워져 있어야 한다. bunfig.toml 의 preload 로 이 파일이 가장 먼저 로드된다.

process.env.APP_ENV ??= 'development'
process.env.DATABASE_URL ??= 'postgres://test:test@127.0.0.1:5432/test'
process.env.REDIS_URL ??= 'redis://127.0.0.1:6379'
process.env.KAFKA_BROKERS ??= '127.0.0.1:9092'

// 두 시크릿은 서로 달라야 한다(validateEnv 가 강제). MFA 우회 방지의 2차 방어선이므로
// 테스트에서도 같은 제약을 지킨다.
process.env.JWT_AUTH_SECRET ??= 'test-auth-secret-000000000000000000000000'
process.env.JWT_MFA_SECRET ??= 'test-mfa-secret-1111111111111111111111111'

process.env.LOG_LEVEL ??= 'error'
