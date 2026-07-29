# 벤더링된 SignalR 자바스크립트 클라이언트

`signalr.min.js` — `@microsoft/signalr` 8.0.7 의 브라우저 번들.

## 왜 CDN 이 아니라 벤더링인가

운영 콘솔은 **내부망 전용**이다. 인터넷으로 나가는 경로가 없는 망에 두는 것을 전제로
설계했는데, 스크립트를 CDN 에서 받으면 그 전제가 깨진다 — 정확히 격리된 환경에서만
실시간 갱신이 죽고, 개발 환경에서는 재현되지 않는다.

CSP 도 같은 방향을 가리킨다. nginx 가 `script-src 'self'` 를 내려주므로 외부 호스트의
스크립트는 어차피 차단된다.

## 갱신 방법

```bash
curl -fsSL -o signalr.min.js \
  https://cdnjs.cloudflare.com/ajax/libs/microsoft-signalr/8.0.7/signalr.min.js
```

버전을 올릴 때는 서버 측 `Microsoft.AspNetCore.SignalR` 과 major 를 맞춘다. 프로토콜은
major 안에서 호환되지만, 넘어가면 협상이 실패하고 증상은 "연결만 안 됨" 으로 나타난다.
