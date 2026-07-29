#!/usr/bin/env bash
# 개발용 자체서명 인증서.
#
# 운영은 certbot 이 발급한 것을 같은 경로에 놓는다. 개발에서 HTTPS 를 통째로 빼지 않는 이유는,
# 그러면 Secure 쿠키·HSTS·리다이렉트 같은 것들이 개발에서만 다르게 동작해 배포 후에야 문제가
# 드러나기 때문이다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CERT_DIR="$ROOT/nginx/certs"

# compose 보다 먼저 만들어 둔다. 디렉토리가 없는 채로 컨테이너가 뜨면 Docker 가 root 소유로
# 생성해 버리고, 그다음부터는 이 스크립트가 인증서를 쓸 수 없다.
mkdir -p "$CERT_DIR"
if [[ ! -w "$CERT_DIR" ]]; then
  echo "쓸 수 없다: $CERT_DIR (Docker 가 root 소유로 만들었을 수 있다)" >&2
  echo "  복구: docker run --rm -v \"$ROOT/nginx:/n\" alpine chown -R \$(id -u):\$(id -g) /n/certs" >&2
  exit 1
fi

if [[ -f "$CERT_DIR/fullchain.pem" && -f "$CERT_DIR/privkey.pem" ]]; then
  echo "인증서가 이미 있다: ${CERT_DIR#"$ROOT"/}"
  exit 0
fi

openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout "$CERT_DIR/privkey.pem" \
  -out "$CERT_DIR/fullchain.pem" \
  -subj "/CN=localhost/O=Photogram Dev" \
  -addext "subjectAltName=DNS:localhost,DNS:photogram.local,IP:127.0.0.1"

chmod 644 "$CERT_DIR/fullchain.pem"
chmod 600 "$CERT_DIR/privkey.pem"
echo "개발 인증서 생성 완료 (localhost, 365일)"
