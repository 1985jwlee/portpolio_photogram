# 이벤트 계약

서비스 간 메시지 정본. 두 파일이 역할을 나눠 갖는다.

| 파일 | 담당 |
|---|---|
| `proto/photogram/v1/*.proto` | 메시지 **형태** — 필드, 타입, 호환성 |
| `topics.json` | 토픽명, 파티션 키, 컨슈머 그룹 |

protobuf 는 "이 토픽에 어떤 메시지가 흐르는가" 를 표현하지 못하므로 둘이 상호보완이다.

## 왜 protobuf 인가

JSON 대비 얻는 것은 크기가 아니라 **계약 강제력**이다.

- 4개 언어(TS·Go·C#·Python)가 같은 `.proto` 에서 코드를 생성한다. 손으로 미러링한 타입은
  언젠가 갈라지고, 갈라져도 파싱은 성공해서 발견이 늦다.
- `buf breaking` 이 필드 번호 재사용·타입 변경·필드 삭제를 CI 에서 막는다. protobuf 는
  타입만 호환되면 파싱에 성공하므로, 이 게이트가 없으면 **런타임 에러 없이 값만 틀린** 배포가
  나간다 — 가장 발견이 늦는 종류의 사고다.
- 명시적 presence(`optional`)로 "0" 과 "미설정" 이 구분된다. 좌표·보정값처럼 0 이 합법인
  필드에서 이 구분이 없으면, 지오코딩 실패한 POI 가 적도 위 (0,0) 에 찍힌다.

**스키마 레지스트리는 쓰지 않는다.** 대신 봉투에 `version` 을 싣고 `buf breaking` 을 게이트로
삼는다. 레지스트리는 운영 컴포넌트가 하나 더 늘고 브로커와 별개의 가용성 축이 생기는데,
이 규모에서는 그 비용이 이득보다 크다. 서비스 수가 늘면 재검토할 결정이다.

## 봉투

```protobuf
message EventEnvelope {
  EventMeta meta = 1;
  oneof payload {
    PostCreated post_created = 10;
    // …
  }
}
```

토픽만으로 타입이 결정되는데도 봉투 + `oneof` 를 쓰는 이유:

1. 여러 토픽을 한 컨슈머가 구독할 때 분기가 **타입 안전**해진다. `google.protobuf.Any` 는
   런타임 타입 조회라 컴파일러가 누락된 분기를 잡아주지 못한다.
2. `buf breaking` 이 `oneof` 필드 추가·제거까지 검사한다.
3. 메타데이터를 페이로드마다 반복 선언하지 않는다.

필드 번호는 **10부터 띄워 배정**한다. 메타 영역(1~9)을 나중에 넓힐 여지를 남기기 위해서다.

### EventMeta

| 필드 | 의미 |
|---|---|
| `event_id` | **UUIDv7**. 시간순 정렬되므로 컨슈머측 중복제거 테이블의 PK 로 써도 인덱스가 파편화되지 않는다 |
| `occurred_at` | 도메인 사건 발생 시각 (브로커 수신 시각이 아니다) |
| `producer` | 발행 서비스명 |
| `trace_id` | 엣지에서 심어 끝까지 전파. 사후 재구성은 불가능하다 |
| `version` | 파괴적 변경 시 증가. 모르는 버전은 처리하지 않고 DLQ 로 — 조용히 잘못 해석하는 것보다 낫다 |

## 토픽

| 토픽 | 발행 | 구독 | 파티션 키 |
|---|---|---|---|
| `photogram.post.created` | api | feed, notification, poi-crawler | `authorId` |
| `photogram.post.deleted` | api | feed, media | `authorId` |
| `photogram.media.uploaded` | api | media | `mediaId` |
| `photogram.media.processed` | media | api, imaging | `mediaId` |
| `photogram.imaging.completed` | imaging | api | `mediaId` |
| `photogram.social.followed` | api | feed, notification | `followeeId` |
| `photogram.social.unfollowed` | api | feed | `followeeId` |
| `photogram.engagement.liked` | api | notification | `postId` |
| `photogram.engagement.commented` | api | notification | `postId` |
| `photogram.notification.requested` | api | notification | `recipientId` |
| `photogram.poi.resolved` | poi-crawler | api | `locationLabel` |

**파티션 키는 분산이 아니라 순서를 기준으로 고른다.** `post.created` 를 `authorId` 로 묶는 이유는
한 작성자의 생성→삭제가 역순으로 도착하지 않게 하기 위해서다. `postId` 로 키를 잡으면 분산은
고르지만 그 보장이 사라지고, 삭제가 생성보다 먼저 도착하면 고아 타임라인 행이 남는다.

## 두 전송 경로

| | Kafka | Redis Pub/Sub |
|---|---|---|
| 싣는 것 | 도메인 이벤트 | 브라우저·앱까지의 마지막 한 홉 |
| 내구성 | 보존·재생 가능 | 소실 허용 |
| 아무도 안 듣고 있으면 | 나중에 전달 | 버려짐 |

연결되지 않은 클라이언트에 "새 좋아요" 를 밀어 넣는 것은 무의미하다 — 알림 행은 이미
Postgres 에 있고 다음 조회에서 보인다. 이 홉을 Kafka 에 올리면 아무도 소비하지 않는 내구성과
사용자 수만큼의 파티션 문제를 함께 얻는다.

반대로 feed-service 가 내려간 동안의 `POST_CREATED` 는 반드시 재생되어야 하므로 Redis Pub/Sub
에 둘 수 없다.

```
api ──Kafka──> notification-service ──> Postgres (내구적 알림 행)
                       │
                       └──Redis Pub/Sub──> api (WS 게이트웨이) ──> web / mobile
```

## 전달 보장

**발행**은 트랜잭셔널 아웃박스를 쓴다. 이벤트 행을 도메인 쓰기와 같은 트랜잭션에 넣고 릴레이가
이후에 발행한다. 인라인 발행은 답 없는 실패가 둘이다 — 커밋 후 브로커 장애면 이벤트가 사라지고,
발행 후 커밋 실패면 존재하지 않는 게시물을 announce 한다.

여러 API 인스턴스가 릴레이를 동시에 돌리므로 `SELECT … FOR UPDATE SKIP LOCKED` 로 배치를
집는다. 잠금 없이 SELECT 하면 인스턴스 수만큼 중복 발행된다.

**구독**은 at-least-once + `event_id` 중복제거다. 컨슈머는 `INSERT … ON CONFLICT DO NOTHING`
의 성공 여부로 "처음 보는 이벤트인가" 를 판정한다. SELECT 후 INSERT 는 리밸런스로 두 컨슈머가
같은 이벤트를 잡았을 때 둘 다 통과한다.

오프셋은 핸들러 성공 후 커밋한다. 처리 불가 메시지는 DLQ 로 보내고 오프셋을 전진시킨다 —
커밋하지 않으면 같은 독약 메시지를 영원히 재처리하고 파티션이 움직이지 않는다.

## 스키마 변경 절차

1. **추가 변경**(새 optional 필드): 버전 그대로. 컨슈머는 모르는 필드를 무시한다.
2. **파괴적 변경**: `meta.version` 증가 + 모든 컨슈머가 배포될 때까지 양쪽 처리.
3. **필드 번호는 절대 재사용하지 않는다.** 삭제 시 `reserved` 로 막는다.
4. `buf generate` 로 4개 언어 산출물을 갱신하고 같은 커밋에 포함한다.

```bash
cd contracts
buf lint
buf breaking --against '.git#branch=main,subdir=contracts'
buf generate
```
