#!/usr/bin/env bash
# .env 를 가리는 셸 변수 검출.
#
# docker compose 의 ${VAR} 치환은 **셸 환경을 .env 보다 우선**한다. 다른 프로젝트에서
# export 해 둔 같은 이름의 변수가 있으면 .env 값이 조용히 무시되고, 컨테이너는 엉뚱한
# 브로커·DB 를 바라본 채로 정상 기동한다 — 증상은 한참 뒤 런타임 오류로만 나타난다.
#
# 실제로 겪음: 셸의 KAFKA_BROKERS 가 다른 프로젝트 주소를 가리켜 컨슈머가 붙지 못했다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${1:-$ROOT/.env}"
[[ -f "$ENV_FILE" ]] || { echo "$ENV_FILE 이 없다"; exit 1; }

shadowed=()
while IFS= read -r line; do
  [[ "$line" =~ ^[[:space:]]*# ]] && continue
  [[ "$line" =~ ^[[:space:]]*$ ]] && continue
  key="${line%%=*}"
  key="${key//[[:space:]]/}"
  [[ -z "$key" ]] && continue

  # 셸에 같은 이름이 있고 값이 .env 와 다르면 가려진 것이다.
  if [[ -n "${!key+x}" ]]; then
    want="${line#*=}"
    [[ "${!key}" != "$want" ]] && shadowed+=("$key")
  fi
done < "$ENV_FILE"

if ((${#shadowed[@]})); then
  echo "셸 환경변수가 .env 를 덮어쓴다:" >&2
  for k in "${shadowed[@]}"; do
    printf '  %-28s 셸=%s\n' "$k" "${!k}" >&2
  done
  echo >&2
  echo "compose 는 셸 값을 우선한다. 다음 중 하나로 실행한다:" >&2
  echo "  env $(printf -- '-u %s ' "${shadowed[@]}")docker compose up -d" >&2
  echo "  또는 해당 변수를 unset 한 뒤 다시 시도" >&2
  exit 1
fi

echo "환경변수 충돌 없음"
