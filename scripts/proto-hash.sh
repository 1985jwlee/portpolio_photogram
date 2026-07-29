#!/usr/bin/env bash
# .proto 파일들의 내용 해시.
#
# 이미지에 구워진 생성 코드가 그 .proto 로부터 나온 것인지 확인하는 데 쓴다.
# 코드젠은 buf 원격 플러그인(BSR)을 호출하므로 네트워크와 신뢰 가능한 TLS 체인이 필요한데,
# 컨테이너 빌드에서 그것을 보장할 수 없다. 그래서 코드젠은 빌드 *전* 단계로 두고,
# 이미지 빌드는 "생성물이 최신인가" 만 검증한다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROTO_DIR="${1:-$ROOT/contracts/proto}"

# 파일명 순서를 고정한다. find 의 반환 순서는 파일시스템마다 달라서, 정렬하지 않으면
# 같은 내용에서도 해시가 달라진다.
find "$PROTO_DIR" -name '*.proto' -type f | LC_ALL=C sort | xargs cat | sha256sum | cut -d' ' -f1
