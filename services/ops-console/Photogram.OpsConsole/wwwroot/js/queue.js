// 심사 큐 실시간 갱신.
//
// 인라인 `<script>` 가 아니라 별도 파일인 이유는 CSP 다. nginx 가 `script-src 'self'` 를
// 내려주므로 인라인 스크립트는 nonce 없이는 실행되지 않는다 — 그런데 그 차단은 화면에
// 아무 표시도 남기지 않아서, 실시간 갱신만 조용히 죽고 페이지는 멀쩡해 보인다.
//
// 허브 주소는 여기 박지 않는다. 앱이 리버스 프록시 뒤 `/ops` 서브패스에 붙으므로 그 값은
// 서버만 알고, 서버가 data 속성으로 넘겨준다.

(function () {
    'use strict';

    var root = document.getElementById('queue-realtime');
    if (!root) return;

    var hubUrl = root.dataset.hubUrl;
    if (!hubUrl) return;

    if (typeof signalR === 'undefined') {
        // 클라이언트 스크립트를 못 불러왔다. 실시간은 부가 기능이므로 조용히 포기하되,
        // 왜 갱신이 안 되는지는 콘솔에 남긴다.
        console.warn('SignalR 클라이언트를 불러오지 못했습니다 — 실시간 갱신이 비활성화됩니다');
        return;
    }

    // 여러 운영자가 같은 큐를 본다. 폴링으로 두면 갱신 주기만큼 같은 건을 두 사람이
    // 잡고 있게 되므로, 조치가 적용되는 즉시 신호를 받아 새로고침한다.
    var connection = new signalR.HubConnectionBuilder()
        .withUrl(hubUrl)
        .withAutomaticReconnect()
        .build();

    connection.on('queueChanged', function () {
        window.location.reload();
    });

    connection.start().catch(function (error) {
        // 실시간이 끊겨도 화면은 동작해야 한다 — 수동 새로고침으로 최신 상태를 볼 수 있다.
        console.warn('실시간 연결 실패, 수동 새로고침이 필요합니다', error);
    });
})();
