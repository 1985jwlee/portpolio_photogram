using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace Photogram.OpsConsole.Hubs;

/// <summary>
/// 운영 대시보드 실시간 허브.
/// <para>
/// 심사 큐는 여러 운영자가 동시에 본다. 폴링으로 두면 갱신 주기만큼 같은 건을 두 사람이
/// 잡고 있게 되므로, 조치가 적용되는 즉시 밀어준다.
/// </para>
/// </summary>
[Authorize]
public sealed class DashboardHub : Hub
{
    /// <summary>큐 갱신을 받을 그룹. 대시보드를 연 세션만 참여한다.</summary>
    public const string QueueGroup = "moderation-queue";

    public override async Task OnConnectedAsync()
    {
        await Groups.AddToGroupAsync(Context.ConnectionId, QueueGroup).ConfigureAwait(false);
        await base.OnConnectedAsync().ConfigureAwait(false);
    }

    // 연결이 끊기면 SignalR 이 그룹에서 자동으로 제거한다. 명시적 정리를 넣으면
    // 재연결 시점에 중복 제거를 시도하다 예외가 난다.
}

/// <summary>
/// 허브 외부에서 알림을 보내는 얇은 래퍼.
/// <para>
/// 서비스가 <c>IHubContext</c> 를 직접 들면 SignalR 타입이 도메인 로직 전반에 퍼지고,
/// 테스트할 때마다 허브를 흉내내야 한다.
/// </para>
/// </summary>
public sealed class OpsNotifier(IHubContext<DashboardHub> hub, ILogger<OpsNotifier> logger)
{
    public async Task QueueChangedAsync(CancellationToken ct)
    {
        try
        {
            await hub.Clients.Group(DashboardHub.QueueGroup)
                .SendAsync("queueChanged", ct)
                .ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // best-effort. 알림 실패가 이미 커밋된 조치를 되돌리게 두면 안 된다 —
            // 운영자는 새로고침으로 최신 상태를 본다.
            logger.LogWarning(ex, "큐 갱신 알림 실패");
        }
    }
}
