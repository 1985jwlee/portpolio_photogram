#!/usr/bin/env bash
# 계약 드리프트 게이트.
#
# contracts/topics.json 의 토픽 상수가 각 언어의 미러에 전부 존재하는지 확인한다.
# 메시지 *형태* 는 protobuf 가 강제하지만, "어떤 토픽이 있는가" 는 protobuf 가 표현하지
# 못하므로 이 스크립트가 담당한다.
#
# 실제로 잡힌 사고: topics.json 에 IMAGING_COMPLETED / POI_RESOLVED 를 추가하고 TS 미러를
# 갱신하지 않아 컴파일 단계까지 발견되지 않았다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOPICS="$ROOT/contracts/topics.json"
fail=0

# JSON 은 python3 로 읽는다. jq 는 배포판마다 있고 없고가 갈려, 게이트가 조용히 건너뛰어지는
# 것이 드리프트를 놓치는 가장 흔한 경로다. python3 는 이 저장소의 서비스 하나가 이미 요구한다.
command -v python3 >/dev/null || { echo "python3 가 필요하다"; exit 2; }

json_get() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["version"])' "$1"; }
# topics 는 {상수명: 토픽문자열} 맵이다. 미러가 담는 것은 토픽 문자열이므로 값을 낸다.
json_topics() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("\n".join(d["topics"].values()))' "$1"; }

note()  { printf '  \033[32mOK\033[0m     %-14s %s\n' "$1" "$2"; }
drift() { printf '  \033[31mDRIFT\033[0m  %-14s %s\n' "$1" "$2"; fail=1; }

check_mirror() {
  local label="$1" file="$2"
  if [[ ! -f "$file" ]]; then
    drift "$label" "미러 파일 없음: ${file#"$ROOT"/}"
    return
  fi
  local missing=()
  while read -r topic; do
    grep -qF "'$topic'" "$file" || grep -qF "\"$topic\"" "$file" || missing+=("$topic")
  done < <(json_topics "$TOPICS")

  if ((${#missing[@]})); then
    drift "$label" "누락: ${missing[*]}"
  else
    note "$label" "${file#"$ROOT"/}"
  fi
}

echo "계약 검증 — topics.json v$(json_get "$TOPICS")"

check_mirror "typescript" "$ROOT/api/src/configs/kafka.topics.ts"
check_mirror "go/media"   "$ROOT/services/media/topics.go"
check_mirror "go/feed"    "$ROOT/services/feed/topics.go"
check_mirror "csharp"     "$ROOT/services/notification/Photogram.Notification/Messaging/Topics.cs"
check_mirror "python"     "$ROOT/services/imaging/contracts.py"

echo
echo "protobuf 검사"
( cd "$ROOT/contracts" && bunx @bufbuild/buf lint ) && note "buf lint" "통과" || fail=1

# 호환성 검사는 main 대비로만 의미가 있다. 로컬 첫 커밋 전에는 비교 대상이 없으므로 건너뛴다.
if git -C "$ROOT" rev-parse --verify main >/dev/null 2>&1; then
  ( cd "$ROOT/contracts" && bunx @bufbuild/buf breaking --against "$ROOT/.git#branch=main,subdir=contracts" ) \
    && note "buf breaking" "호환성 유지" || fail=1
else
  echo "  (skip)  buf breaking — main 브랜치 없음"
fi

echo
if (( fail )); then
  echo "계약 드리프트 발견. topics.json 과 미러를 같은 커밋에서 갱신해야 한다."
  exit 1
fi
echo "모든 스택이 계약과 일치한다."
