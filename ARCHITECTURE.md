# 아키텍처

시스템이 어떻게 나뉘어 있고, 데이터가 어디로 흐르며, 무엇이 어긋날 수 있는지.

---

## 스키마 소유

**DB 스키마가 서비스 경계다.** 각 서비스가 자기 스키마를 단독 소유하고, 남의 테이블을 읽지
않는다. 스키마 간 FK 도 없다 — FK 를 걸면 배포·마이그레이션 순서가 서비스 간에 묶이고,
경계를 나눈 이유가 사라진다.

| 스키마 | 소유 | 주요 테이블 |
|---|---|---|
| `core` | api | `user_data` · `post_data` · `follow_data` · `comment_data` · `like_data` · `outbox_data` |
| `media` | media-service | `media_asset` · `media_variant` |
| `feed` | feed-service | `follow_edge`(프로젝션) · `author_post`(프로젝션) · `feed_entry` |
| `notify` | notification-service | `notification` · `processed_event` |
| `ops` | ops-console | `content_report` · `moderation_action` · `audit_log` |
| `imaging` | imaging-service | 필터 적용 이력 |

### 프로젝션이 필요한 이유

`feed` 는 팔로우 그래프와 게시물 목록의 **사본**을 갖는다. 정본은 `core` 에 있다.

중복처럼 보이지만 대안이 더 나쁘다:

- **api 의 테이블을 직접 읽으면** — 스키마 변경이 곧 feed-service 의 장애가 된다. 팬아웃은
  게시 1건당 팔로워 수만큼의 조회를 하므로, 그 부하가 사용자 요청 경로와 같은 커넥션 풀을
  두고 경쟁한다.
- **이벤트에 팔로워 목록을 실으면** — 팔로워 100만 계정의 이벤트가 100만 개 id 를 담는다.

대가는 결과적 일관성이다. 팔로우 직후 게시물이 늦게 뜰 수 있으나 그 지연은 이벤트 전파
시간(수십 ms)이라 실사용에서 문제가 되지 않는다.

---

## 게시 흐름

가장 많은 서비스를 지나는 경로다. 각 단계가 왜 그 자리에 있는지가 설계의 핵심이다.

```
1. 클라이언트 → api : 업로드 준비 요청
   api → presigned URL 발급 (이미지 바이트를 api 가 만지지 않는다)

2. 클라이언트 → 오브젝트 스토리지 : 원본 직접 업로드

3. 클라이언트 → api : 게시물 작성 (mediaIds)
   ┌─ 한 트랜잭션 ─────────────────────────────┐
   │ post_data (status=PENDING_MEDIA)          │
   │ post_media_data                            │
   │ user_data.post_count += 1                  │
   │ outbox_data ← POST_CREATED                 │
   └────────────────────────────────────────────┘
   → 즉시 응답. 이미지 처리를 기다리지 않는다.

4. 아웃박스 릴레이 → Kafka : POST_CREATED
5. media-service : 파생본 4종 생성 → MEDIA_PROCESSED
6. api : 변형본 URL 비정규화 → status=PUBLISHED → WS 로 작성자에게 알림
7. feed-service : 팬아웃 판정 → 팔로워 타임라인 반영
```

**왜 `PENDING_MEDIA` 가 필요한가.** 이미지 파생본 생성은 수 초가 걸린다. 작성 요청이 그것을
기다리면 사용자가 몇 초를 본다. 기다리지 않고 완료로 두면 깨진 이미지가 노출된다. 중간
상태를 두고 준비되면 WS 로 밀어주는 것이 유일하게 둘 다 피하는 방법이다.

**왜 아웃박스인가.** 인라인 발행은 답 없는 실패가 둘이다 — 커밋 후 브로커 장애면 이벤트가
사라지고(그 게시물은 아무의 타임라인에도 들어가지 않는다), 발행 후 커밋 실패면 존재하지
않는 게시물을 announce 한다. 이벤트 행을 같은 트랜잭션에 넣으면 둘 다 불가능해진다.

대가는 "적어도 한 번" 이다. 컨슈머가 `event_id` 로 중복을 걸러내는 것이 전제다.

여러 api 인스턴스가 릴레이를 동시에 돌리므로 `SELECT … FOR UPDATE SKIP LOCKED` 로 배치를
집는다. 잠금 없이 SELECT 하면 인스턴스 수만큼 중복 발행된다.

---

## 이벤트 경로

| 토픽 | 발행 | 구독 | 파티션 키 |
|---|---|---|---|
| `post.created` | api | feed, notification, poi-crawler | `authorId` |
| `post.deleted` | api | feed, media | `authorId` |
| `media.uploaded` | api | media | `mediaId` |
| `media.processed` | media | api, imaging | `mediaId` |
| `imaging.completed` | imaging | api | `mediaId` |
| `social.followed` | api | feed, notification | `followeeId` |
| `social.unfollowed` | api | feed | `followeeId` |
| `engagement.liked` | api | notification | `postId` |
| `engagement.commented` | api | notification | `postId` |
| `poi.resolved` | poi-crawler | api | `locationLabel` |

**파티션 키는 분산이 아니라 순서를 기준으로 고른다.** `post.created` 를 `authorId` 로 묶는
이유는 한 작성자의 생성→삭제가 역순으로 도착하지 않게 하기 위해서다. `postId` 로 키를
잡으면 분산은 고르지만 그 보장이 사라지고, 삭제가 생성보다 먼저 도착하면 고아 타임라인 행이
남는다.

---

## 두 전송 경로

```
api ──Kafka──> notification-service ──> Postgres (내구적 알림 행)
                       │
                       └──Redis Pub/Sub──> api (WS 게이트웨이) ──> web / mobile

알림 조회 (GET /api/notifications):
web/mobile ──> api (authguard) ──HTTP(내부)──> notification-service ──> notify 스키마
```

조회에서 api 가 `notify` 를 직접 읽지 않는 이유는 ADR 0001 그대로다 — 소유자가 서빙하고
api 는 그 앞의 게이트웨이로만 선다. 이 한 홉이 **동기 HTTP** 인 것은 조회가 사용자를
기다리게 하는 요청이기 때문이다. 이벤트로 만들면 응답을 되돌릴 경로가 없다.

내부 API 는 공유 키 한 겹으로 보호되고 컨테이너 네트워크 밖으로 게시되지 않는다. 사용자
인증·인가는 api 의 authguard 가 끝낸 뒤 `recipientId` 만 넘긴다 — JWT 검증을 C# 에 복제하면
서명 키가 두 언어에 흩어지고, 한쪽만 회전됐을 때 조용히 갈라진다.

| | Kafka | Redis Pub/Sub |
|---|---|---|
| 싣는 것 | 도메인 이벤트 | 클라이언트까지의 마지막 한 홉 |
| 내구성 | 보존·재생 가능 | 소실 허용 |
| 아무도 안 듣고 있으면 | 나중에 전달 | 버려짐 |

연결되지 않은 클라이언트에 "새 좋아요" 를 밀어 넣는 것은 무의미하다 — 알림 행은 이미
Postgres 에 있고 다음 조회에서 보인다. 이 홉을 Kafka 에 올리면 아무도 소비하지 않는
내구성과 사용자 수만큼의 파티션 문제를 함께 얻는다.

반대로 feed-service 가 내려간 동안의 `POST_CREATED` 는 반드시 재생되어야 하므로 Redis
Pub/Sub 에 둘 수 없다.

---

## 인가

도메인 인가는 **`usecase.visibility.ts` 한 곳**에 모여 있다. 피드·프로필·게시물 상세·댓글
작성이 전부 이 함수를 통과한다.

판정 순서:

1. **본인** — 항상 보인다. 비공개 계정 소유자가 자기 글을 못 보면 안 된다.
2. **PRIVATE** — 작성자 외 아무에게도 안 보인다. 팔로워도 예외가 아니다.
3. **비공개 계정 또는 FOLLOWERS** — 승인된 팔로우가 필요하다.
4. **비로그인** — 팔로우 관계를 가질 수 없으므로 거부.

`PENDING` 은 팔로워가 아니다. 승인 대기 중인 요청을 팔로우로 취급하면 요청만 보내면 볼 수
있게 된다. 이 판정은 api 의 가시성 필터와 feed-service 의 백필 양쪽에 있다.

**쓰기 라우트에도 같은 판정을 건다.** 조회에만 걸고 댓글 작성을 빠뜨리면, 비공개 게시물의
존재와 id 를 아는 사람이 댓글로 개입할 수 있다.

운영 권한은 별도 축이다. ops-console 은 자체 쿠키 세션을 쓰고 서비스 API 의 JWT 를 공유하지
않는다 — 둘을 섞으면 "운영자니까 남의 비공개 계정도 보이겠지" 로 이어진다.

---

## 실패 처리

| 상황 | 정책 | 근거 |
|---|---|---|
| 컨슈머 처리 실패 | 기록 후 오프셋 커밋 | 커밋을 미루면 같은 독약 메시지를 영원히 재처리하고 파티션이 전진하지 않는다 |
| 중복 이벤트 | `event_id` 로 `INSERT … ON CONFLICT` | SELECT 후 INSERT 는 리밸런스 시 두 컨슈머가 둘 다 통과한다 |
| 미디어 처리 실패 | `status=FAILED` 로 **이벤트 발행** | 침묵하면 게시물이 PENDING_MEDIA 에 영구히 머물고 작성자는 느린 건지 깨진 건지 모른다 |
| 캐시 쓰기 실패 | 경고만 남기고 진행 | DB 가 정본이므로 다음 조회에서 재구축된다 |
| 레이트리밋 조회 실패 | **fail-open** | 캐시 장애가 전 사용자 잠금이 되면 안 된다 |
| 워커 큐 포화 | **블로킹**(백프레셔) | 드롭은 기록 없이 작업을 잃고, 무한 큐는 OOM 이 된다 |

### 헬스체크

HTTP 포트가 없는 서비스(media·feed·imaging)는 상태 파일의 **신선도**를 본다.
notification-service 는 내부 조회 API(8300)를 갖지만 헬스체크는 같은 방식이다 — HTTP 가
살아 있어도 컨슈머가 멈춰 있으면 알림은 만들어지지 않으므로, 워커의 진행을 봐야 한다.
멈춘 프로세스도 파일은 남기므로, 존재 확인만으로는 "살아 있지만 아무것도 안 하는" 상태를
놓친다.

HTTP 가 있는 서비스는 둘로 나눈다:

- `/health` — liveness. 의존성을 보지 않는다. DB 순단에 재시작이 걸리면 장애가 커진다.
- `/ready` — readiness. 의존성을 본다. 실패하면 LB 에서 빠질 뿐 죽지 않는다.

---

## 관측

`trace_id` 가 엣지에서 발급되어 끝까지 전파된다.

```
nginx (액세스 로그)
  → api (요청 로그 + 응답 헤더 x-trace-id)
    → Kafka 이벤트 meta.trace_id
      → 각 컨슈머 로그
```

사후에 재구성할 수 없으므로 엣지에서 심어야 한다. nginx 로그 포맷이 `$upstream_http_x_trace_id`
를 남기므로, 프록시 로그와 서비스 로그를 이 값으로 이어 붙일 수 있다.

전 서비스가 **한 줄 = 하나의 JSON 객체**로 로깅한다. 자유 텍스트 로그는 수집기에 들어가는
순간 질의가 불가능해지고, 여러 서비스에 걸친 요청을 상관관계로 묶어야 하는 시점에는 이미
필드를 추가할 수 없다.

---

## 알려진 한계

포트폴리오 범위에서 의도적으로 남겨둔 것들이다.

- **단일 Kafka 브로커·복제 계수 1** — 개발 환경 기준. 운영은 최소 3 브로커가 필요하다.
- **마이그레이션을 기동 시 적용** — 단일 인스턴스 전제다. 다중 인스턴스로 가면 배포
  파이프라인의 별도 단계로 빼야 한다. 동시 적용은 마이그레이션 이력을 깨뜨린다.
- **스키마 레지스트리 없음** — 봉투의 `version` 필드와 `buf breaking` 으로 대체했다.
  서비스 수가 늘면 재검토할 결정이다.
- **탐색 탭이 최신순** — 개인화·랭킹은 별도 서비스의 영역이다.
- **DM·스토리 없음** — 기본 SNS 범위로 한정했다.
- **poi-crawler 의 크롤링 대상이 예시 URL** — 실제 배포에서는 사용 약관을 확인한 소스로
  교체해야 한다.
