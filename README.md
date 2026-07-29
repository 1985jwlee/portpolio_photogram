# Photogram

사진 공유 SNS. **폴리글랏 마이크로서비스 모노레포** — TypeScript · Go · C# · Python 네 언어의
서비스 8개가 protobuf 계약 하나로 대화한다.

인스타그램의 기본 기능(가입·팔로우·게시·좋아요·댓글·타임라인·알림)을 구현하되, 관심은
기능 목록이 아니라 **그것을 어떻게 나누고 어떻게 어긋나지 않게 유지하는가**에 있다.

```
                              ┌──────────┐  ┌──────────┐
                              │   web    │  │  mobile  │
                              │ Next.js  │  │React Native│
                              └────┬─────┘  └────┬─────┘
                                   │  BFF        │  Bearer
                                   └──────┬──────┘
                                    ┌─────▼─────┐
                                    │   nginx   │
                                    └─────┬─────┘
                                    ┌─────▼─────────────┐
                                    │       api         │  Bun · Elysia · Drizzle
                                    │  REST + WebSocket │  ← core 스키마 소유
                                    └─────┬─────────────┘
                                          │ Kafka (protobuf)
        ┌──────────────┬──────────────┬───┴──────────┬──────────────┐
        ▼              ▼              ▼              ▼              ▼
   ┌─────────┐   ┌─────────┐   ┌────────────┐  ┌─────────┐   ┌──────────┐
   │  media  │   │  feed   │   │notification│  │ imaging │   │poi-crawler│
   │ Go·Ent  │   │ Go·Ent  │   │  C#·EF Core│  │Py·OpenCV│   │Py·bs4    │
   └─────────┘   └─────────┘   └─────┬──────┘  └─────────┘   └──────────┘
                                     │ Redis Pub/Sub
                                     └──────────► api ──► 브라우저/앱

                              ┌─────────────┐
                              │ ops-console │  C# · Razor · SignalR
                              │ (내부망 전용) │  ← ops 스키마 소유
                              └─────────────┘
```

---

## 검증 상태

전 스택이 실제로 빌드·테스트를 통과한다.

| 서비스 | 스택 | 빌드 | 테스트 |
|---|---|---|---|
| `api` | Bun · Elysia · Drizzle · PostgreSQL | `tsc` 0 오류 | **30** |
| `web` | Next.js 15 · React 19 | `tsc` 0 오류 | — |
| `mobile` | React Native · Expo Router | `tsc` 0 오류 | — |
| `packages/client-core` | TypeScript | `tsc` 0 오류 | — |
| `services/media` | Go · Ent | `go build` · `vet` · `gofmt` | **통과** |
| `services/feed` | Go · Ent | `go build` · `vet` · `gofmt` | **통과** |
| `services/notification` | C# .NET 10 · EF Core | `dotnet build` | **22** |
| `services/ops-console` | C# · Razor · SignalR · EF Core | `dotnet build` | — |
| `services/imaging` | Python 3.12 · OpenCV | — | **36** |
| `services/poi-crawler` | Python 3.12 · BeautifulSoup | — | **34** |
| `nginx` | 1.27 | `nginx -t` 통과 | — |

**총 122개 테스트.** protobuf 계약은 4개 언어로 코드젠되며 `buf lint`·`buf breaking` 이 CI 게이트다.

```bash
cp .env.example .env   # 시크릿 3종(JWT 2개 + 내부 API 키)을 실제 값으로 채운다
make infra-up          # Postgres · Redis · Kafka · MinIO
make contracts         # protobuf 코드젠 (4개 언어) — 이미지 빌드 전에 반드시 1회
make up                # 앱 서비스 (인증서 생성 · 환경변수 충돌 검사 포함)
make test              # 전 스택 단위 테스트
make smoke             # 종단 연기 테스트
```

### 단위 테스트가 답하지 못하는 것

`make smoke` 는 **실제로 띄운 스택**에서 서비스 경계를 넘는 흐름을 확인한다 —
가입 → 로그인 → 팔로우 → presign 발급 → 스토리지 직접 업로드 → 파생본 생성 →
게시물 PUBLISHED 전이 → **파생본 실제 다운로드** → 좋아요 → 알림 도착 → 홈 피드 노출 →
웹 렌더 → **엣지 라우팅과 운영 콘솔**까지 29개 검사.

이 경로에서만 드러나는 결함이 실제로 있었다. 예를 들어 Go 프로듀서가 snappy 로 압축하면
TypeScript 컨슈머(kafkajs)가 코덱을 몰라 크래시하는데, 두 서비스의 단위 테스트는 각각
전부 통과한다. 지금은 압축 코덱이 `contracts/topics.json` 의 계약값이다.

검사를 늘린 것도 같은 이유다. 초기 스모크는 **API 응답에 이미지 URL 이 들어 있는가** 까지만
봤는데, 그 URL 이 실제로 이미지를 돌려주는지는 다른 문제였다 — 사이에 nginx 의 경로 매핑과
스토리지 접근 정책이 있고, 어느 하나만 어긋나도 API 는 계속 200 을 주면서 화면에서는
이미지만 뜨지 않는다. 운영 콘솔도 컨테이너는 healthy 인데 로그인조차 되지 않는 상태였다.
**둘 다 "200 을 받았는가" 가 아니라 "쓸 수 있는가" 를 물어야 드러난다.**

```bash
make smoke
# 29 통과 / 0 실패
```

---

## 왜 이렇게 나눴는가

서비스를 언어별로 나눈 것이 아니라, **부하 특성과 실패 양상이 다른 것**을 나눴다. 언어는
그다음에 각 문제에 맞는 것을 골랐다.

| 서비스 | 분리한 이유 | 언어를 고른 이유 |
|---|---|---|
| `media` | 이미지 처리는 초 단위 CPU 작업. 요청 경로에 두면 게시가 그만큼 느려진다 | Go — CGO 로 Kafka 클라이언트, 이미지 리사이즈가 표준 라이브러리 |
| `feed` | 팬아웃은 게시 1건당 팔로워 수만큼의 쓰기. api 의 커넥션 풀과 경쟁하면 안 된다 | Go — 배치 처리와 동시성 |
| `notification` | 알림 집계 규칙이 도메인 로직과 무관하게 복잡해진다 | C# — EF Core 의 `ExecuteUpdate`, 강한 타입 |
| `ops-console` | 운영 권한과 서비스 권한을 같은 축에 두면 안 된다 | C# — Razor + SignalR 로 서버 렌더 대시보드 |
| `imaging` | 필터는 실험 주기가 빠르다. 배포를 api 와 묶으면 실험이 느려진다 | Python — OpenCV |
| `poi-crawler` | 남의 서버를 크롤링한다. 실패가 잦고 그 실패가 본 서비스를 흔들면 안 된다 | Python — BeautifulSoup |

**DB 스키마가 서비스 경계다.** 각 서비스가 자기 스키마를 단독 소유하고, 남의 테이블을 읽지
않는다. 스키마 간 FK 도 없다 — FK 를 걸면 배포·마이그레이션 순서가 서비스 간에 묶인다.

그 결과 `feed` 는 팔로우 그래프를 **소셜 이벤트로 자기 사본을 만든다**. 정본은 api 의
`core.follow_data` 지만 읽지 않는다. 대가는 수십 ms 의 결과적 일관성이고, 얻는 것은 스키마
독립과 부하 격리다.

---

## 세 가지 설계 결정

### 1. 계약은 protobuf, 게이트는 `buf breaking`

JSON 대비 얻는 것은 크기가 아니라 **강제력**이다.

네 언어가 같은 `.proto` 에서 코드를 생성한다. 손으로 미러링한 타입은 언젠가 갈라지는데,
갈라져도 **파싱은 성공**해서 발견이 늦다 — protobuf 는 타입만 호환되면 값을 읽어낸다.
그래서 필드 번호 재사용·타입 변경·필드 삭제를 CI 에서 막는다.

```
contracts/proto/photogram/v1/*.proto   ← 정본
  → gen/go · gen/ts · gen/csharp · gen/python
  → buf breaking (필드 번호 재사용 차단)
```

명시적 presence(`optional`)를 쓰는 이유도 같다. 좌표처럼 0 이 합법인 필드에서 "0" 과
"미설정" 이 구분되지 않으면, 지오코딩에 실패한 POI 가 적도 위 (0,0) 에 찍힌다.

토픽명·파티션 키는 protobuf 가 표현하지 못하므로 `topics.json` 이 담당하고,
`scripts/verify-contracts.sh` 가 각 언어의 미러와 대조한다. **이 검증이 실제로 드리프트를
잡았다** — 토픽 두 개를 추가하고 TS 미러를 갱신하지 않은 상태가 컴파일 단계까지 살아남았다.

### 2. 하이브리드 팬아웃

타임라인을 만드는 방법은 둘인데, 한쪽만 쓰면 흔한 경우가 비싸진다.

| | 전부 push | 전부 pull |
|---|---|---|
| 문제 | 팔로워 100만 계정의 게시 1건 = 100만 쓰기 | 평범한 사용자의 조회마다 팔로잉 전체 스캔 |

임계값을 두고 나눈다. 임계 이하는 게시 시점에 밀어넣고(push), 초과는 밀지 않고 조회 시점에
병합한다(pull). 임계값은 설정으로 뺐고, push/pull 결정 비율을 상태 파일에 노출해 임계가
적절한지 관측할 수 있게 했다.

### 3. 인증 — 토큰 두 종류, 저장은 플랫폼별

`mfaToken` 과 `authToken` 을 **서로 다른 키로 서명**한다. `kind` 클레임 검사가 1차 방어이고,
키 분리는 그 검사가 빠졌을 때의 2차 방어선이다. api 는 기동 시 두 시크릿이 같으면 거부한다.

저장 방식은 플랫폼에서 갈린다:

| | web | mobile |
|---|---|---|
| 보관 | HttpOnly 쿠키 | `expo-secure-store` (Keychain/Keystore) |
| 전송 | 쿠키 자동 | `Authorization: Bearer` |
| 근거 | JS 가 못 읽음 → XSS 로 탈취 불가 | RN 엔 HttpOnly 가 없음 → OS 보안 저장소가 대응물 |

**서버는 분기하지 않는다.** `authguard` 가 쿠키를 먼저 보고 없으면 Bearer 헤더를 읽으므로,
인가 로직은 하나이고 클라이언트만 다르다.

---

## 구조

```
photogram/
├── contracts/            protobuf 계약 정본 + 4개 언어 코드젠
├── packages/client-core/ web·mobile 공유 (플랫폼 API 비의존인 것만)
├── api/                  REST + WebSocket 허브 · core 스키마
├── web/                  Next.js · BFF 프록시
├── mobile/               React Native · Expo Router
├── services/
│   ├── media/            파생본 생성 (Go · Ent)
│   ├── feed/             팬아웃 (Go · Ent)
│   ├── notification/     알림 집계 (C# · EF Core)
│   ├── ops-console/      심사 큐 (C# · Razor · SignalR)
│   ├── imaging/          필터 (Python · OpenCV)
│   └── poi-crawler/      POI 크롤링 (Python · bs4)
├── nginx/                리버스 프록시 · 레이트리밋 · CSP
├── Jenkinsfile           변경 감지 기반 CI/CD
└── docs/adr/             설계 결정 기록
```

`api` 는 계층이 고정돼 있다: **Controller → Service → UseCase → Repository**. 컨트롤러에
레포지토리 import 가 생기는 순간 같은 비즈니스 규칙이 두 곳에 존재하기 시작한다.

프론트는 **Page → Container → Present** 3계층이다. 컨테이너의 `return` 은 Present 하나여야
하고 감싸는 `div` 조차 두지 않는다 — 컨테이너가 마크업을 그리기 시작하면 "이 요소가 어디
있는가" 에 답이 두 개가 된다.

---

## 개발 중 실제로 잡힌 것들

빌드·테스트를 돌리며 나온 결함이다. 전부 조용히 지나갈 수 있었던 종류다.

| 결함 | 왜 위험한가 |
|---|---|
| 가시성 필터의 캐시 스탬피드 | 피드가 `Promise.all` 로 동시 판정하는데 캐시에 *결과*를 넣어 10건이 전부 미스. 캐시를 `Promise` 로 바꿔 해결 |
| `experimentalDecorators` 누락 | tsyringe 는 레거시 데코레이터를 쓰는데 표준 데코레이터로 해석되어 `@inject` 생성자 주입이 전부 거부 (26건) |
| 계약 미러 드리프트 | `topics.json` 에 토픽 2개를 추가하고 TS 미러를 안 고침 — CI 게이트가 잡으라고 만든 그 문제 |
| buf managed mode 가 `csharp_namespace` 덮어씀 | proto 파일이 스스로를 잘못 설명하는 상태 |
| Ent `sql/upsert` 미활성 | Kafka 가 at-least-once 라 업서트 없이는 재전달이 중복 행이 됨 |
| 공유 패키지가 소비자에게 컴파일러 플래그 강요 | `client-core` 가 `.ts` 확장자 import 를 써서 Next.js 가 통째로 깨짐 |
| nginx 중복 디렉티브 | 공통 스니펫과 WebSocket 블록이 `proxy_read_timeout` 을 둘 다 선언 |

### 배포한 뒤에야 드러난 것들

위가 빌드·테스트에서 나온 것이라면, 아래는 **스택을 띄우고 실제로 써 봐야** 나왔다.
공통점이 하나 있다 — 전부 컨테이너가 `healthy` 인 채로 고장나 있었다.

| 결함 | 왜 안 잡혔는가 |
|---|---|
| 가입 화면에 도달 불가 | `/signup` 은 200 인데 로그인 화면에 링크가 없었다. 가입 → 로그인 방향만 있고 반대가 끊겨, 신규 사용자는 URL 을 직접 치지 않는 한 서비스에 들어올 수 없었다. 라우트 존재와 도달 가능성은 다른 문제다 |
| 가입 비밀번호 규칙 불일치 | 클라이언트 8자 / 서버 10자. 9자를 넣으면 폼은 통과시키고 서버가 거절해, 사용자는 무엇을 고쳐야 하는지 알 수 없었다. **클라이언트가 느슨한 쪽이 특히 나쁘다** |
| **웹이 통째로 백지** | CSP 가 `script-src 'self'` 인데 App Router 는 인라인 `<script>` 로 부팅한다(`self.__next_f.push`). 6개가 전부 차단돼 하이드레이션이 시작되지 않았다. 응답 200 · 자산 전부 200 · 스모크의 문자열 검사는 `<title>` 에 걸려 통과 |
| 이미지가 전혀 뜨지 않음 | `S3_PUBLIC_BASE_URL` 이 `/media` 를 포함해 objectKey 의 `media/` 와 겹쳤고, 버킷은 비공개라 nginx 프록시가 403 을 받았다. API 응답에는 URL 이 정상적으로 들어 있어 스모크가 통과했다 |
| 운영 콘솔에 로그인 불가 | `FallbackPolicy` 가 전 페이지에 인증을 요구하는데 `LoginPath` 가 가리키는 페이지가 없어 `/Login` 이 자기 자신으로 무한 302. 응답이 302 라 헬스체크는 계속 통과 |
| 심사 큐가 항상 500 | 중첩 `GroupBy` 가 EF Core 에서 번역되지 않는다. 컴파일은 통과하고, 로그인이 불가능했던 탓에 아무도 이 화면에 도달하지 못했다 |
| 콘솔 정적 자산 전무 | `wwwroot` 디렉토리 자체가 없어 CSS·SignalR 클라이언트가 404. 페이지는 200 이라 스타일 없이 뜨고 실시간 갱신만 조용히 죽는다 |
| 프록시 뒤 서브패스 미인지 | `UsePathBase`·`UseForwardedHeaders` 가 없어 링크가 `/ops` 없이, 리다이렉트가 `http://` 로 나갔다 |
| `nginx -t` 게이트가 무의미 | `/etc/nginx` 를 통째로 덮어써 이미지의 `mime.types` 까지 가려 **항상** 실패했고, Jenkinsfile 의 `\|\| true` 가 그 실패를 삼켰다 |
| 스토리지 장애가 전체 장애로 | `proxy_pass` 에 호스트명을 리터럴로 써서, MinIO 가 없으면 nginx 설정 로드 자체가 실패했다. 이미지만 못 뜨면 될 일이었다 |

CSP 는 이제 **문서 응답에 한해 Next 미들웨어가 요청마다 nonce 와 함께 발급한다**. nginx 는
그 경로에만 CSP 를 붙이지 않는다 — 헤더가 둘이면 브라우저는 교집합을 적용하므로, nonce 없는
쪽이 남아 있으면 고쳐도 여전히 차단된다. 운영 콘솔은 반대로 인라인 스크립트를 외부 파일로
빼서 정적 CSP 를 그대로 만족시킨다.

고친 것보다 **검사를 늘린 것**이 요점이다. 스모크는 이제 파생본을 실제로 내려받고,
로그인 폼이 마크업에 있는지와 인라인 script 가 CSP 의 nonce 를 달고 있는지를 확인하고,
콘솔에 로그인해 큐를 열고 SignalR 협상까지 확인한다 (17 → 29개 검사).

---

## 문서

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — 데이터 흐름, 스키마 소유, 이벤트 경로
- [`contracts/events.md`](contracts/events.md) — 이벤트 계약, 전달 보장, 스키마 변경 절차
- [`docs/adr/`](docs/adr/) — 설계 결정 기록
- 각 서비스의 `README.md` — 그 서비스에 국한된 결정
