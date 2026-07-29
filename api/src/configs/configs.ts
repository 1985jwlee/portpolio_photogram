// 환경변수 정본.
//
// 프로세스가 환경에서 읽는 값은 전부 여기서 선언하고 기동 시 1회 검증한다. 사용 시점에
// process.env 를 직접 읽으면 오타가 "그 값을 처음 필요로 한 요청" 에서야 드러난다.

function required(key: string): string {
    const value = process.env[key]?.trim()
    if (!value) throw new Error(`필수 환경변수 누락: ${key}`)
    return value
}

function optional(key: string, fallback: string): string {
    return process.env[key]?.trim() || fallback
}

function optionalInt(key: string, fallback: number): number {
    const raw = process.env[key]?.trim()
    if (!raw) return fallback
    const parsed = Number.parseInt(raw, 10)
    if (Number.isNaN(parsed)) throw new Error(`${key} 는 정수여야 한다 (입력값: "${raw}")`)
    return parsed
}

function optionalBool(key: string, fallback: boolean): boolean {
    const raw = process.env[key]?.trim().toLowerCase()
    if (!raw) return fallback
    return raw === 'true' || raw === '1'
}

const appEnv = optional('APP_ENV', 'development')
const isProduction = appEnv === 'production'

export const env = {
    appEnv,
    isProduction,
    serviceName: 'api',
    port: optionalInt('PORT', 4000),
    publicOrigin: optional('PUBLIC_ORIGIN', 'http://localhost:3000'),

    postgres: {
        // 접속정보를 한 문자열로 둔다. 다섯 개 변수로 쪼개면 스테이징 호스트에 운영 비밀번호가
        // 짝지어지는 사고가 언젠가 난다.
        url: required('DATABASE_URL'),
        poolMax: optionalInt('DATABASE_POOL_MAX', 20),
    },

    redis: { url: optional('REDIS_URL', 'redis://127.0.0.1:6379') },

    kafka: {
        brokers: optional('KAFKA_BROKERS', '127.0.0.1:9092').split(',').map((b) => b.trim()),
        clientId: optional('KAFKA_CLIENT_ID', 'photogram-api'),
        groupId: optional('KAFKA_GROUP_ID', 'photogram-api'),
    },

    storage: {
        // 업로드는 presigned URL 로 오브젝트 스토리지에 직접 올린다. API 가 이미지 바이트를
        // 중계하면 대용량 업로드가 곧바로 API 인스턴스의 메모리·대역폭 문제가 된다.
        endpoint: optional('S3_ENDPOINT', 'http://127.0.0.1:9000'),
        /**
         * presigned URL 에 쓸 주소.
         *
         * 서명은 URL 의 호스트에 묶인다. 컨테이너 내부 주소(`http://minio:9000`)로 서명하면
         * 브라우저·모바일이 그 호스트를 해석하지 못해 업로드가 통째로 불가능하다.
         * 서버끼리의 접근(endpoint)과 클라이언트가 닿는 주소를 분리한다.
         */
        publicEndpoint: optional('S3_PUBLIC_ENDPOINT', optional('S3_ENDPOINT', 'http://127.0.0.1:9000')),
        publicBaseUrl: optional('S3_PUBLIC_BASE_URL', 'http://localhost:9000/photogram'),
        bucket: optional('S3_BUCKET', 'photogram'),
        accessKey: optional('S3_ACCESS_KEY', 'photogram'),
        secretKey: optional('S3_SECRET_KEY', 'photogram'),
        region: optional('S3_REGION', 'us-east-1'),
        presignTtlSeconds: optionalInt('S3_PRESIGN_TTL_SECONDS', 300),
    },

    auth: {
        // 절대 기본값을 두지 않는다. 폴백 서명키가 운영에 올라가면 인증이 통째로 무력화되는데
        // 아무 에러도 나지 않아 발견이 늦다.
        authTokenSecret: required('JWT_AUTH_SECRET'),
        mfaTokenSecret: required('JWT_MFA_SECRET'),
        issuer: optional('JWT_ISSUER', 'photogram'),
        /** authToken TTL. HttpOnly 쿠키로만 전달된다. */
        authTokenTtlSeconds: optionalInt('JWT_AUTH_TTL_SECONDS', 60 * 60 * 8),
        /** mfaToken TTL. 짧게 유지해 탈취 시 재사용 창을 좁힌다. */
        mfaTokenTtlSeconds: optionalInt('JWT_MFA_TTL_SECONDS', 300),
        mfaMaxAttempts: optionalInt('MFA_MAX_ATTEMPTS', 5),
        cookieDomain: process.env.AUTH_COOKIE_DOMAIN?.trim() || undefined,
    },

    limits: {
        maxMediaPerPost: optionalInt('MAX_MEDIA_PER_POST', 10),
        maxCaptionLength: optionalInt('MAX_CAPTION_LENGTH', 2200),
        maxCommentLength: optionalInt('MAX_COMMENT_LENGTH', 1000),
        feedPageSize: optionalInt('FEED_PAGE_SIZE', 20),
        /** 업로드 1건의 상한. presign 발급 단계에서 거른다 — 스토리지에 올라간 뒤 거부하면 이미 비용이다. */
        maxUploadBytes: optionalInt('MAX_UPLOAD_BYTES', 15 * 1024 * 1024),
        /** 이 수를 넘는 팔로워를 가진 계정은 write 팬아웃 대상에서 제외한다 (ADR-0002). */
        highFanoutThreshold: optionalInt('HIGH_FANOUT_THRESHOLD', 5000),
    },

    /**
     * 알림 조회 API. notify 스키마 소유자(notification-service)가 서빙하고 api 는 그 앞에 선다.
     * api 가 그 테이블을 직접 읽으면 스키마 경계가 무너진다(ADR 0001).
     */
    notification: {
        baseUrl: optional('NOTIFICATION_API_URL', 'http://notification-service:8300'),
        internalKey: optional('NOTIFICATION_INTERNAL_KEY', ''),
        timeoutMs: optionalInt('NOTIFICATION_TIMEOUT_MS', 3000),
    },

    outbox: {
        relayIntervalMs: optionalInt('OUTBOX_RELAY_INTERVAL_MS', 500),
        relayBatchSize: optionalInt('OUTBOX_RELAY_BATCH_SIZE', 100),
        maxAttempts: optionalInt('OUTBOX_MAX_ATTEMPTS', 8),
    },

    /** 프로세스마다 고유해야 한다. 두 프로세스가 같은 값을 쓰면 결국 중복 ID 가 발급된다. */
    snowflakeWorkerId: optionalInt('SNOWFLAKE_WORKER_ID', 1),

    features: { swagger: optionalBool('ENABLE_SWAGGER', !isProduction) },
} as const

/** 기동 시 1회 호출. 조합이 잘못된 설정은 첫 요청이 아니라 여기서 막는다. */
export function validateEnv(): void {
    if (env.auth.authTokenSecret === env.auth.mfaTokenSecret) {
        // 두 토큰이 같은 키로 서명되면 mfaToken 을 authToken 자리에 넣어도 서명 검증을 통과한다.
        // kind 클레임 검사가 이를 막지만, 키 분리는 그 검사가 빠졌을 때의 2차 방어선이다.
        throw new Error('JWT_AUTH_SECRET 과 JWT_MFA_SECRET 은 서로 달라야 한다 (MFA 우회 방지)')
    }
    if (env.auth.authTokenSecret.length < 32) {
        throw new Error('JWT_AUTH_SECRET 은 최소 32자 이상이어야 한다')
    }
    // 운영에서 빈 키면 알림 조회가 401 로 전부 실패한다. 첫 사용자 요청이 아니라 기동에서 막는다.
    if (env.isProduction && env.notification.internalKey.length < 16) {
        throw new Error('NOTIFICATION_INTERNAL_KEY 는 16자 이상이어야 한다 (notification-service 와 동일한 값)')
    }
}
