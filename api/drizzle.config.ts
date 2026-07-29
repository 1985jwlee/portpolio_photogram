import { defineConfig } from 'drizzle-kit'

// 마이그레이션은 커밋되는 산출물이다. drizzle-kit push 로 운영 스키마를 직접 바꾸지 않는다 —
// push 는 diff 를 즉석에서 계산해 적용하므로 리뷰할 대상이 남지 않고, 롤백 대상도 없다.
export default defineConfig({
    schema: './src/configs/pgschema/schema.ts',
    out: './drizzle',
    dialect: 'postgresql',
    dbCredentials: {
        url: process.env.DATABASE_URL ?? 'postgres://photogram:photogram@127.0.0.1:5432/photogram',
    },
    // core 스키마만 이 서비스가 소유한다. media·feed·notify 는 각 서비스의 마이그레이션이
    // 관리하므로, 여기서 introspect 대상에 넣으면 남의 테이블을 지우는 diff 가 생성된다.
    schemaFilter: ['core'],
    verbose: true,
    strict: true,
})
