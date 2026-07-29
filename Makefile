# 개발 명령 모음.
#
# 언어가 다섯이라 각각의 관용 명령을 외우기 어렵다. 여기에 모아 진입 장벽을 낮춘다.

SHELL := /bin/bash
.DEFAULT_GOAL := help

.PHONY: help
help: ## 사용 가능한 명령
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

# ------------------------------------------------------------------ 계약

.PHONY: contracts
contracts: ## protobuf 코드젠 (4개 언어)
	cd contracts && bunx @bufbuild/buf generate
	# 생성 시점의 .proto 해시를 남긴다. 이미지 빌드가 이 값으로 stale 여부를 판정한다.
	bash scripts/proto-hash.sh > contracts/gen/.proto-hash
	@echo "코드젠 완료 — .proto-hash $$(cat contracts/gen/.proto-hash | cut -c1-12)"

.PHONY: contracts-check
contracts-check: ## 생성 코드가 현재 .proto 와 일치하는지만 확인 (코드젠 안 함)
	@test -f contracts/gen/.proto-hash || { echo "생성 코드 없음 — 'make contracts' 를 먼저 실행한다"; exit 1; }
	@test "$$(bash scripts/proto-hash.sh)" = "$$(cat contracts/gen/.proto-hash)" \
		|| { echo ".proto 가 바뀌었는데 생성 코드가 낡았다 — 'make contracts' 를 실행한다"; exit 1; }
	@echo "생성 코드 최신"

.PHONY: contracts-verify
contracts-verify: ## 계약 드리프트 검증
	cd contracts && bunx @bufbuild/buf lint
	bash scripts/verify-contracts.sh

# ------------------------------------------------------------------ 인프라

.PHONY: infra-up
infra-up: ## 인프라 기동 (Postgres·Redis·Kafka·MinIO)
	docker compose -f docker-compose.infra.yml up -d
	@echo "인프라 준비 대기 중…"
	@docker compose -f docker-compose.infra.yml ps

.PHONY: infra-down
infra-down: ## 인프라 종료 (데이터 보존)
	docker compose -f docker-compose.infra.yml down

.PHONY: infra-reset
infra-reset: ## 인프라 초기화 (데이터 삭제)
	docker compose -f docker-compose.infra.yml down -v

.PHONY: up
up: ## 앱 서비스 기동 (인프라가 먼저 떠 있어야 한다)
	bash scripts/check-env-shadow.sh
	bash scripts/dev-cert.sh
	docker compose up -d --build
	# 앱 컨테이너가 재생성되면 IP 가 바뀐다. nginx 는 업스트림을 기동 시 한 번만 해석하므로
	# 마지막에 다시 띄워야 502 가 남지 않는다.
	docker compose restart nginx

.PHONY: down
down:  ## 앱 서비스 종료
	docker compose down

# -------------------------------------------------------------------- 검증

.PHONY: smoke
smoke: ## 종단 연기 테스트 — 가입→로그인→업로드→게시→좋아요→알림→피드 (스택 기동 상태에서)
	bash scripts/e2e-smoke.sh

.PHONY: test
test: test-ts test-go test-dotnet test-python ## 전 스택 테스트

.PHONY: test-ts
test-ts: ## TypeScript (api·web·mobile·client-core)
	cd packages/client-core && bunx tsc --noEmit
	cd api && bunx tsc --noEmit && bun test
	cd web && bunx tsc --noEmit
	cd mobile && bunx tsc --noEmit

.PHONY: test-go
test-go: ## Go (media·feed)
	cd services/media && go vet ./... && go test ./...
	cd services/feed  && go vet ./... && go test ./...

.PHONY: test-dotnet
test-dotnet: ## C# (notification·ops-console)
	dotnet test services/notification/Photogram.Notification.Tests/Photogram.Notification.Tests.csproj --nologo -v q
	dotnet build services/ops-console/Photogram.OpsConsole/Photogram.OpsConsole.csproj --nologo -v q

.PHONY: test-python
test-python: ## Python (imaging·poi-crawler)
	cd services/imaging     && .venv/bin/python -m pytest -q
	cd services/poi-crawler && .venv/bin/python -m pytest -q

.PHONY: nginx-check
nginx-check: ## nginx 설정 문법 검증
	# /etc/nginx 를 통째로 덮어쓰면 안 된다. 이미지가 들고 있는 mime.types 까지 가려져
	# "mime.types 없음" 으로 항상 실패하고, 그 실패는 문법과 아무 상관이 없다.
	# 우리 파일만 얹는다 — 컴포즈가 마운트하는 것과 같은 목록이다.
	#
	# --add-host 는 upstream 해석을 위한 것이다. nginx 는 설정 로드 시점에 upstream 의
	# 호스트명을 해석하므로, 컴포즈 네트워크 밖에서는 문법이 멀쩡해도 "host not found"
	# 로 죽는다. 더미 IP 를 물려 해석만 통과시키고 문법을 본다.
	@test -f nginx/certs/fullchain.pem || bash scripts/dev-cert.sh
	docker run --rm \
	  --add-host api:127.0.0.1 --add-host web:127.0.0.1 --add-host ops-console:127.0.0.1 \
	  -v "$(PWD)/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" \
	  -v "$(PWD)/nginx/conf.d:/etc/nginx/conf.d:ro" \
	  -v "$(PWD)/nginx/snippets:/etc/nginx/snippets:ro" \
	  -v "$(PWD)/nginx/certs:/etc/nginx/certs:ro" \
	  nginx:1.27-alpine nginx -t

# ------------------------------------------------------------------ 마이그레이션

# 평시에 이 타깃은 필요 없다. 다섯 서비스 모두 기동 시 자기 스키마를 스스로 적용한다
# (api=drizzle, notification·ops-console=EF Core, media·feed=Ent).
#
# 필요해지는 것은 인스턴스를 여러 개 띄울 때다. N 개가 동시에 뜨면 N 개가 동시에
# 마이그레이션을 시도한다. 배포 파이프라인에서 이것을 먼저 한 번 돌리고 앱을 띄우면
# 그 경합이 사라진다.
.PHONY: migrate
migrate: ## 마이그레이션을 앱 기동과 분리해 먼저 적용 (다중 인스턴스 배포용)
	# .env 를 읽어 넘긴다. 이 타깃은 컨테이너 밖에서 도는데, 컴포즈가 주입하던 값이
	# 여기엔 없어서 그냥 실행하면 "연결 문자열 없음" 으로 죽는다.
	set -a && . ./.env && set +a && cd api && bun run db:migrate
	set -a && . ./.env && set +a && cd services/notification/Photogram.Notification \
		&& Notification__DatabaseConnectionString="$$NOTIFY_DB_CONNECTION" dotnet ef database update
	set -a && . ./.env && set +a && cd services/ops-console/Photogram.OpsConsole \
		&& Ops__DatabaseConnectionString="$$OPS_DB_CONNECTION" dotnet ef database update
	@echo "Go 서비스(media·feed)는 Ent 가 기동 시 적용한다 — 별도 단계가 없다"
