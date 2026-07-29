# media-service

`photogram.media.uploaded` 를 구독해 이미지 파생본을 만들고 `photogram.media.processed` 를
발행한다. Go · flat 패키지 · Ent · Kafka in/out. HTTP 서버 없음.

## flat 패키지 구조

모든 파일이 `package main` 이고 **파일 하나가 하나의 책임**을 갖는다.

| 파일 | 책임 |
|---|---|
| `main.go` | 기동 순서, 시그널, 우아한 소진 |
| `config.go` | 환경변수 로드·검증 |
| `topics.go` | 계약 미러 (`verify-contracts.sh` 대상) |
| `codec.go` | protobuf 봉투 인코딩 + 버전 게이트 |
| `messaging.go` | 컨슈머 / 프로듀서 / 바운디드 워커풀 |
| `handler.go` | 처리 파이프라인 |
| `pipeline.go` | 디코드 · 리사이즈 · 인코드 |
| `infra.go` | 오브젝트 스토리지 + Ent 레포지토리 |
| `state.go` | 메트릭 · 상태 파일 |
| `ent/schema/` | Ent 스키마 (`media` DB 스키마 단독 소유) |
| `all_test.go` | 유닛 테스트 단일 파일 |

파일이 20개를 넘거나 새 프로토콜이 추가되기 전까지 `internal/` 로 쪼개지 않는다. 그 아래에서는
패키지 경계가 캡슐화로 얻는 것보다 탐색 비용으로 잃는 것이 크다.

## 파이프라인

```
media.uploaded
  → 자산 행 업서트 (at-least-once 대비)
  → PENDING → PROCESSING 전이로 소유권 주장
  → 원본 조회 → 디코드 → 파생본 4종 → 업로드
  → DB 반영(트랜잭션) → media.processed 발행
```

## 설계 결정

**실패도 이벤트를 낸다.** 어느 단계에서 실패하든 `status=FAILED` 로 발행한다. 침묵하면 게시물이
`PENDING_MEDIA` 에 영구히 머물고, 작성자는 느린 건지 깨진 건지 알 수 없다.

**상태 전이로 중복 처리를 막는다.** `PENDING` 인 경우에만 `PROCESSING` 으로 갱신되므로, 재전달로
두 워커가 같은 자산을 잡아도 한쪽만 통과한다. 조회 후 갱신은 그 사이 둘 다 `PENDING` 을 보는
창을 남긴다.

**업스케일하지 않는다.** 원본보다 큰 규격은 건너뛴다. 400px 원본에 1920px 변형본을 만들면 같은
정보를 담은 큰 파일만 늘어난다. `THUMB` 만 예외 — UI 가 존재를 가정한다.

**크기 검사는 디코드 전에.** 바이트 상한과 픽셀 수 상한을 헤더만 읽고 먼저 건다. 디코드 후에
검사하면 압축 폭탄이 이미 메모리를 다 먹은 뒤다.

**드롭이 아니라 백프레셔.** 워커 큐는 유한하고 가득 차면 디스패치가 블로킹한다. 컨슈머가 멈추고
오프셋 커밋이 밀려 브로커측 lag 으로 관측된다 — 조용히 버리면 기록조차 남지 않는다.

**헬스체크는 존재가 아니라 신선도.** HTTP 포트가 없으므로 상태 파일의 수정 시각을 본다.
멈춘 프로세스도 파일은 남긴다.

## 명령

```bash
go generate ./...          # Ent 코드 생성 (--feature sql/upsert)
go build ./...
go test ./...
go vet ./... && gofmt -l .
```

Docker 빌드는 `CGO_ENABLED=1` 과 `-tags musl` 이 필수다. `musl` 태그가 없으면 Alpine 에 없는
glibc 심볼을 링크하고, 그 실패는 빌드가 아니라 런타임에 나타난다.
