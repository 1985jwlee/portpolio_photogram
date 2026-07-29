#!/usr/bin/env bash
# 종단 연기 테스트.
#
# 유닛 테스트가 답하지 못하는 것만 확인한다: 서비스 경계를 넘는 흐름이 실제로 이어지는가.
# 가입 → 로그인 → 게시 → 좋아요 → (Kafka → notification-service → notify 스키마) → 알림 조회.
#
# 실패하면 어느 단계에서 끊겼는지가 곧 진단이다. 그래서 단계마다 응답 코드를 찍는다.
set -uo pipefail

# HTTPS 로 친다. nginx 가 HTTP 를 301 로 넘기며, 개발 인증서는 자체서명이라 -k 가 필요하다.
BASE="${BASE:-https://localhost}"
CURL=(curl -sSk)
STAMP="$(date +%s)"
PASS=0; FAIL=0

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; PASS=$((PASS+1)); }
bad()  { printf '  \033[31m✗\033[0m %s — %s\n' "$1" "$2"; FAIL=$((FAIL+1)); }
step() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# 응답 코드는 {code, data} 봉투에서 꺼낸다. HTTP 상태만 보면 200 안의 실패를 놓친다.
jget() { python3 -c 'import json,sys;d=json.load(sys.stdin);
p=sys.argv[1].split(".")
for k in p:
    if d is None: break
    d = d[int(k)] if k.isdigit() and isinstance(d,list) else (d.get(k) if isinstance(d,dict) else None)
print("" if d is None else d)' "$1" 2>/dev/null; }

api() { # method path body [token]
  local method="$1" path="$2" body="${3:-}" token="${4:-}"
  local args=(-sSk -X "$method" "$BASE$path" -H 'content-type: application/json')
  [[ -n "$token" ]] && args+=(-H "authorization: Bearer $token")
  [[ -n "$body"  ]] && args+=(-d "$body")
  curl "${args[@]}" 2>/dev/null
}

# 레이트리밋을 비운다. 가입은 IP 당 시간 5회라, 이 스크립트를 두 번만 돌려도 2002 로 막힌다.
# 개발 스택 전용 동작이며 SMOKE_KEEP_LIMITS=1 로 끌 수 있다.
if [[ "${SMOKE_KEEP_LIMITS:-0}" != "1" ]]; then
  docker exec photogram-infra-redis-1 sh -c \
    'redis-cli --scan --pattern "*ratelimit*" | xargs -r redis-cli del' >/dev/null 2>&1 \
    && echo "레이트리밋 초기화" || echo "레이트리밋 초기화 건너뜀(개발 스택 아님)"
fi

step "0. 헬스체크"
health="$("${CURL[@]}" "$BASE/health" 2>/dev/null)"
[[ -n "$health" ]] && ok "api /health 응답" || { bad "api /health" "응답 없음"; exit 1; }

step "1. 가입 — 작성자(A)와 반응자(B)"
for u in "author_$STAMP" "liker_$STAMP"; do
  r="$(api POST /api/auth/signup "{\"email\":\"$u@example.com\",\"username\":\"$u\",\"displayName\":\"$u\",\"password\":\"Passw0rd!$STAMP\"}")"
  code="$(echo "$r" | jget code)"
  [[ "$code" == "0" ]] && ok "가입 $u" || bad "가입 $u" "code=$code $(echo "$r" | head -c 120)"
done

step "2. 로그인 — authToken 발급"
declare -A TOKEN
for u in "author_$STAMP" "liker_$STAMP"; do
  r="$(api POST /api/auth/signin "{\"identity\":\"$u\",\"password\":\"Passw0rd!$STAMP\"}")"
  code="$(echo "$r" | jget code)"
  t="$(echo "$r" | jget data.authToken)"
  if [[ "$code" == "0" && -n "$t" ]]; then TOKEN[$u]="$t"; ok "로그인 $u"
  else bad "로그인 $u" "code=$code $(echo "$r" | head -c 160)"; fi
done
AUTHOR="author_$STAMP"; LIKER="liker_$STAMP"
[[ -n "${TOKEN[$AUTHOR]:-}" ]] || { echo "로그인 실패로 중단"; exit 1; }

step "3. 세션 조회 — 토큰이 실제로 인가되는가"
r="$(api GET /api/auth/session "" "${TOKEN[$AUTHOR]}")"
[[ "$(echo "$r" | jget code)" == "0" ]] && ok "세션 조회 ($(echo "$r" | jget data.username))" \
  || bad "세션 조회" "$(echo "$r" | head -c 160)"

step "4. 인가 경계 — 토큰 없이 보호 라우트"
r="$(api GET /api/auth/session)"
c="$(echo "$r" | jget code)"
[[ "$c" != "0" && -n "$c" ]] && ok "미인증 거절 (code=$c)" || bad "미인증 거절" "통과해 버렸다"

step "5. 팔로우 — B가 A를 (social.followed 이벤트)"
r="$(api POST "/api/users/$AUTHOR/follow" "" "${TOKEN[$LIKER]}")"
c="$(echo "$r" | jget code)"
[[ "$c" == "0" ]] && ok "팔로우" || bad "팔로우" "code=$c $(echo "$r" | head -c 160)"

step "6. 미디어 업로드 — presign → 스토리지 직접 PUT → 완료 통지"
r="$(api POST /api/media/prepare-upload '{"mimeType":"image/jpeg","bytes":2048}' "${TOKEN[$AUTHOR]}")"
MEDIA_ID="$(echo "$r" | jget data.mediaId)"
UPLOAD_URL="$(echo "$r" | jget data.uploadUrl)"
if [[ -n "$MEDIA_ID" && -n "$UPLOAD_URL" ]]; then ok "presign 발급 ($MEDIA_ID)"
else bad "presign 발급" "$(echo "$r" | head -c 200)"; fi

if [[ -n "${UPLOAD_URL:-}" ]]; then
  # 최소 JPEG 한 장을 만들어 실제로 올린다. presign 서명이 맞는지는 이 PUT 만이 답한다.
  python3 -c "
import base64,sys
# 1x1 JPEG
sys.stdout.buffer.write(base64.b64decode('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='))
" > /tmp/pg-smoke.jpg
  http_code="$(curl -sSk -o /dev/null -w '%{http_code}' -X PUT -H 'content-type: image/jpeg' --data-binary @/tmp/pg-smoke.jpg "$UPLOAD_URL" 2>/dev/null)"
  [[ "$http_code" == "200" ]] && ok "스토리지 PUT (HTTP $http_code)" || bad "스토리지 PUT" "HTTP $http_code"

  r="$(api POST "/api/media/$MEDIA_ID/uploaded" '{"filterPreset":"NONE"}' "${TOKEN[$AUTHOR]}")"
  c="$(echo "$r" | jget code)"
  [[ "$c" == "0" ]] && ok "업로드 완료 통지" || bad "업로드 완료 통지" "code=$c"
fi

step "6b. 게시물 작성 (post.created 이벤트)"
r="$(api POST /api/posts "{\"caption\":\"연기 테스트 $STAMP\",\"visibility\":\"PUBLIC\",\"mediaIds\":[\"$MEDIA_ID\"]}" "${TOKEN[$AUTHOR]}")"
c="$(echo "$r" | jget code)"; POST_ID="$(echo "$r" | jget data.postId)"
if [[ "$c" == "0" && -n "$POST_ID" ]]; then ok "게시물 작성 ($POST_ID)"
else bad "게시물 작성" "code=$c $(echo "$r" | head -c 200)"; fi

step "6c. 미디어 파이프라인 — 게시물이 PUBLISHED 로 올라오는가"
# media-service 가 파생본을 만들고 그 결과가 게시물에 반영되기까지는 비동기다.
published=""
for i in $(seq 1 20); do
  r="$(api GET "/api/posts/$POST_ID" "" "${TOKEN[$AUTHOR]}")"
  st="$(echo "$r" | jget data.status)"
  if [[ "$st" == "PUBLISHED" ]]; then published="$r"; break; fi
  sleep 1.5
done
if [[ -n "$published" ]]; then
  nv="$(echo "$published" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(sum(len(m.get("variants") or []) for m in d["data"]["media"]))' 2>/dev/null)"
  ok "게시물 PUBLISHED (파생본 ${nv:-?}개)"
else
  bad "게시물 PUBLISHED" "30초 동안 status=${st:-?} 에 머무름"
fi

step "6d. 파생본 전달 — API 가 준 URL 을 브라우저처럼 실제로 받아본다"
# 여기까지의 검사는 전부 "API 응답에 URL 이 들어 있는가" 만 봤다. URL 이 실제로 이미지를
# 돌려주는지는 다른 문제다 — 그 사이에 nginx 의 경로 매핑과 스토리지의 접근 정책이 있고,
# 둘 중 하나만 어긋나도 API 는 계속 200 을 주면서 화면에서는 이미지만 안 뜬다.
# 그 상태는 어느 단위 테스트로도, 이 스크립트의 다른 어느 단계로도 드러나지 않는다.
if [[ -n "$published" ]]; then
  VARIANT_URL="$(echo "$published" | python3 -c 'import json,sys
d=json.load(sys.stdin)
for m in d["data"]["media"]:
    for v in (m.get("variants") or []):
        print(v["url"]); raise SystemExit
' 2>/dev/null)"
  if [[ -n "$VARIANT_URL" ]]; then
    read -r vcode vtype < <(curl -sSk -o /dev/null -w '%{http_code} %{content_type}' "$VARIANT_URL" 2>/dev/null)
    if [[ "$vcode" == "200" && "$vtype" == image/* ]]; then
      ok "파생본 GET ($vcode, $vtype)"
    else
      bad "파생본 GET" "HTTP $vcode type=${vtype:-?} url=$VARIANT_URL"
    fi
  else
    bad "파생본 GET" "응답에 variant URL 이 없다"
  fi
else
  bad "파생본 GET" "게시물이 PUBLISHED 가 아니라 건너뜀"
fi

step "7. 좋아요 — B가 A의 게시물에 (engagement.liked 이벤트)"
if [[ -n "${POST_ID:-}" ]]; then
  r="$(api POST "/api/posts/$POST_ID/like" "" "${TOKEN[$LIKER]}")"
  c="$(echo "$r" | jget code)"
  [[ "$c" == "0" ]] && ok "좋아요" || bad "좋아요" "code=$c $(echo "$r" | head -c 160)"
else bad "좋아요" "게시물 없음"; fi

step "8. 알림 — Kafka → notification-service → notify 스키마 → api"
# 비동기 경로다. 아웃박스 릴레이 + 컨슈머 + 집계를 거치므로 즉시 나타나지 않는다.
found=""
for i in $(seq 1 20); do
  r="$(api GET /api/notifications "" "${TOKEN[$AUTHOR]}")"
  c="$(echo "$r" | jget code)"
  n="$(echo "$r" | python3 -c 'import json,sys
try: d=json.load(sys.stdin); print(len((d.get("data") or {}).get("items") or []))
except Exception: print(0)' 2>/dev/null)"
  if [[ "${n:-0}" -gt 0 ]]; then found="$r"; break; fi
  sleep 1.5
done
if [[ -n "$found" ]]; then
  ok "알림 도착 ($(echo "$found" | python3 -c 'import json,sys;d=json.load(sys.stdin);i=d["data"]["items"];print(", ".join(x["kind"] for x in i))'))"
else
  bad "알림 도착" "20회 폴링(30초) 동안 비어 있음 — 마지막 응답 code=${c:-?}"
fi

step "8b. 홈 피드 — feed-service 프로젝션이 타임라인에 반영되는가"
# B는 A를 팔로우했으므로 A의 게시물이 B의 홈에 보여야 한다. 이 경로는
# post.created → Kafka → feed-service(프로젝션) → api(팬아웃 조회) 를 전부 지난다.
in_feed=""
for i in $(seq 1 20); do
  r="$(api GET /api/feed/home "" "${TOKEN[$LIKER]}")"
  if echo "$r" | grep -q "$POST_ID"; then in_feed="yes"; break; fi
  sleep 1.5
done
[[ -n "$in_feed" ]] && ok "홈 피드에 게시물 노출" \
  || bad "홈 피드" "30초 동안 나타나지 않음 — 마지막 code=$(echo "$r" | jget code)"

step "9. 웹 — 로그인 화면이 브라우저에서 실제로 동작하는가"
# 이전에는 "Photogram" 문자열만 봤는데, 그것은 <title> 에도 들어 있어서 **본문이 비어도**
# 통과했다. 실제로 그 상태가 있었다 — CSP 가 Next 의 인라인 부트스트랩을 막아 화면이
# 백지인데, 응답 200 · 자산 200 · 문자열 존재로 전부 초록이었다.
#
# 그래서 두 가지를 따로 묻는다: 마크업이 실제로 있는가, 그리고 브라우저가 그 스크립트를
# 실행할 수 있는가.
LOGIN_HTML="$(mktemp)"; LOGIN_HDR="$(mktemp)"
"${CURL[@]}" -o "$LOGIN_HTML" -D "$LOGIN_HDR" "$BASE/login" 2>/dev/null

# (1) 로그인 폼이 마크업에 있는가. title 이 아니라 본문에서 확인한다.
if grep -q 'type="password"' "$LOGIN_HTML" && grep -q '<form' "$LOGIN_HTML"; then
  ok "web /login 폼 렌더"
else
  bad "web /login 폼 렌더" "본문에 로그인 폼이 없다 — 응답은 $(wc -c <"$LOGIN_HTML") 바이트"
fi

# (1b) 가입으로 갈 수 있는가.
#      /signup 라우트가 200 이어도 로그인 화면에 진입점이 없으면 신규 사용자는 URL 을
#      직접 치지 않는 한 서비스에 들어올 수 없다. 라우트 존재와 도달 가능성은 다른 문제다.
if grep -q '가입하기' "$LOGIN_HTML"; then
  ok "web /login → 가입 진입점"
else
  bad "web /login → 가입 진입점" "로그인 화면에서 /signup 으로 갈 방법이 없다"
fi

SIGNUP_HTML="$(mktemp)"
"${CURL[@]}" -o "$SIGNUP_HTML" "$BASE/signup" 2>/dev/null
if grep -q 'type="password"' "$SIGNUP_HTML" && grep -q '이미 계정이' "$SIGNUP_HTML"; then
  ok "web /signup 폼 렌더 + 로그인 복귀 경로"
else
  bad "web /signup" "가입 폼 또는 로그인 복귀 경로가 없다"
fi

# 클라이언트 최소 길이가 서버(api 의 TSignUpRequest)보다 느슨하면, 통과시킨 입력을 서버가
# 거절해 사용자는 폼에서 아무 지적도 받지 못한 채 일반 오류만 본다.
srv_min="$(grep -o 'password: t.String({ minLength: [0-9]*' api/src/configs/pgschema/typebox.ts | head -1 | grep -o '[0-9]*$')"
cli_min="$(grep -o 'minLength="[0-9]*"' "$SIGNUP_HTML" | grep -o '[0-9]*' | sort -n | tail -1)"
[[ -n "$srv_min" && "$cli_min" == "$srv_min" ]] \
  && ok "가입 비밀번호 규칙 일치 (클라 $cli_min = 서버 $srv_min)" \
  || bad "가입 비밀번호 규칙" "클라 ${cli_min:-?} vs 서버 ${srv_min:-?} — 느슨한 쪽이 조용히 거절된다"
rm -f "$SIGNUP_HTML"

# (2) CSP 와 script 태그가 맞물리는가.
#     헤더가 둘이면 브라우저는 교집합을 적용하므로, 개수부터 본다.
csp_count="$(grep -ci 'content-security-policy' "$LOGIN_HDR" || true)"
if [[ "$csp_count" -ne 1 ]]; then
  bad "web CSP 헤더" "${csp_count}개 — 1개여야 한다(nginx 와 Next 가 동시에 발급하면 nonce 가 무효가 된다)"
else
  nonce="$(grep -i 'content-security-policy' "$LOGIN_HDR" | grep -o "nonce-[A-Za-z0-9+/=]*" | head -1 | cut -d- -f2-)"
  if [[ -z "$nonce" ]]; then
    bad "web CSP nonce" "CSP 에 nonce 가 없다 — 인라인 부트스트랩이 차단되어 화면이 백지가 된다"
  else
    # 인라인 script(= src 없는 것) 가 전부 이 nonce 를 달고 있어야 실행된다.
    bare="$(grep -o '<script[^>]*>' "$LOGIN_HTML" | grep -vc 'src=' || true)"
    tagged="$(grep -o '<script[^>]*>' "$LOGIN_HTML" | grep -v 'src=' | grep -c "nonce=\"$nonce\"" || true)"
    [[ "$bare" -gt 0 && "$bare" -eq "$tagged" ]] \
      && ok "web CSP nonce 적용 (인라인 script $tagged/$bare)" \
      || bad "web CSP nonce 적용" "인라인 script $bare개 중 $tagged개만 nonce — 나머지는 브라우저가 차단한다"
  fi
fi
rm -f "$LOGIN_HTML" "$LOGIN_HDR"

step "10. 엣지 라우팅 — nginx 가 각 업스트림으로 실제로 보내는가"
# 라우팅 규칙은 컨테이너가 전부 건강해도 틀릴 수 있다. 경로를 잘못 매핑하면 해당
# 업스트림이 아니라 기본 location 인 web 으로 흘러가고, 그러면 200 이 아니라 web 의
# 404 가 돌아온다 — 컨테이너 헬스체크는 전부 초록인 채로.

# 외부 감시가 보는 엣지 헬스. web 의 라우트는 /api/healthz 라 nginx 가 경로를 바꿔줘야 한다.
hz="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$BASE/healthz" 2>/dev/null)"
[[ "$hz" == "200" ]] && ok "엣지 /healthz ($hz)" || bad "엣지 /healthz" "HTTP $hz — web 의 /api/healthz 로 매핑됐는지 확인"

# 운영 콘솔. 내부망 대역만 허용하므로 개발 스택에서는 도커 브리지(172.16/12)로 들어와 통과한다.
oz="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$BASE/ops/healthz" 2>/dev/null)"
case "$oz" in
  200) ok "운영 콘솔 /ops/healthz ($oz)" ;;
  403) ok "운영 콘솔 접근 차단 ($oz) — 내부망 대역 밖에서 실행 중" ;;
  *)   bad "운영 콘솔 /ops/healthz" "HTTP $oz — PathBase 와 nginx location 이 어긋났을 수 있다" ;;
esac

# PathBase 가 실제로 붙는지. 링크·정적 파일이 /ops 없이 나가면 프록시 뒤에서 전부 깨진다.
if [[ "$oz" == "200" ]]; then
  ops_html="$("${CURL[@]}" "$BASE/ops/Login" 2>/dev/null)"
  if echo "$ops_html" | grep -q '"/ops/css/ops.css"'; then
    ok "운영 콘솔 PathBase 적용 (정적 경로에 /ops 프리픽스)"
  else
    bad "운영 콘솔 PathBase" "정적 경로에 /ops 프리픽스가 없다 — Ops__PathBase 확인"
  fi

  # 정적 자산이 실제로 있는지. 참조만 맞고 파일이 없으면 화면은 뜨는데 스타일이 빠지고
  # 실시간 갱신이 죽는다 — 200 만 보는 검사로는 드러나지 않는다.
  css="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$BASE/ops/css/ops.css" 2>/dev/null)"
  js="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$BASE/ops/lib/signalr/signalr.min.js" 2>/dev/null)"
  [[ "$css" == "200" && "$js" == "200" ]] && ok "운영 콘솔 정적 자산 (css=$css signalr=$js)" \
    || bad "운영 콘솔 정적 자산" "css=$css signalr=$js"

  # 로그인 → 심사 큐. 큐 질의는 EF Core 번역 한계에 걸리기 쉬운데, 그 실패는 컴파일도
  # 헬스체크도 통과하고 **이 화면을 실제로 열어야만** 드러난다. 그래서 여기서 연다.
  OPS_USER="${OPS_OPERATOR_USERNAME:-admin}"
  OPS_PASS="${OPS_OPERATOR_PASSWORD:-photogram-dev}"
  JAR="$(mktemp)"
  # Razor Pages 는 POST 에 antiforgery 토큰을 요구한다. 폼에서 꺼내 그대로 돌려준다.
  csrf="$("${CURL[@]}" -c "$JAR" "$BASE/ops/Login" 2>/dev/null \
    | grep -o 'name="__RequestVerificationToken"[^>]*value="[^"]*"' | sed 's/.*value="//;s/"//')"
  login_code="$(curl -sSk -b "$JAR" -c "$JAR" -o /dev/null -w '%{http_code}' \
    -X POST "$BASE/ops/Login" \
    --data-urlencode "Username=$OPS_USER" \
    --data-urlencode "Password=$OPS_PASS" \
    --data-urlencode "__RequestVerificationToken=$csrf" 2>/dev/null)"

  if [[ "$login_code" == "302" ]]; then
    ok "운영 콘솔 로그인 ($OPS_USER)"
    queue_code="$("${CURL[@]}" -b "$JAR" -o /dev/null -w '%{http_code}' "$BASE/ops/Queue" 2>/dev/null)"
    [[ "$queue_code" == "200" ]] && ok "심사 큐 렌더 ($queue_code)" \
      || bad "심사 큐 렌더" "HTTP $queue_code — 큐 질의가 런타임에 실패했을 수 있다(컨테이너 로그 확인)"

    neg="$(curl -sSk -b "$JAR" -o /dev/null -w '%{http_code}' \
      -X POST "$BASE/ops/hubs/dashboard/negotiate?negotiateVersion=1" 2>/dev/null)"
    [[ "$neg" == "200" ]] && ok "SignalR 협상 ($neg)" || bad "SignalR 협상" "HTTP $neg"
  else
    bad "운영 콘솔 로그인" "HTTP $login_code — 계정 설정(Ops__Operators__0__*) 확인"
  fi
  rm -f "$JAR"
fi

printf '\n\033[1m결과: %d 통과 / %d 실패\033[0m\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
