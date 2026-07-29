using System.Text.Json;
using Microsoft.Extensions.Options;
using Photogram.Notification.Configuration;
using Photogram.Notification.Services;

namespace Photogram.Notification.Workers;

/// <summary>
/// 상태 파일 기록 + 주기적 정리.
/// <para>
/// HTTP 포트가 없으므로 liveness 를 엔드포인트로 확인할 수 없다. 주기적으로 상태 파일을 쓰고
/// 컨테이너 헬스체크가 그 **신선도**를 본다 — 멈춘 프로세스도 파일은 남기므로, 존재 확인만
/// 으로는 "살아 있지만 아무것도 안 하는" 상태를 놓친다.
/// </para>
/// </summary>
public sealed class MaintenanceWorker(
    IOptions<NotificationOptions> options,
    IServiceScopeFactory scopeFactory,
    ServiceMetrics metrics,
    ILogger<MaintenanceWorker> logger) : BackgroundService
{
    private readonly NotificationOptions _options = options.Value;
    private readonly DateTimeOffset _startedAt = DateTimeOffset.UtcNow;

    private static readonly TimeSpan StateInterval = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan PruneInterval = TimeSpan.FromHours(6);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await WriteStateAsync("starting").ConfigureAwait(false);

        var lastPrune = DateTimeOffset.UtcNow;
        // PeriodicTimer 는 Task.Delay 루프와 달리 실행 시간만큼 주기가 밀리지 않는다.
        using var timer = new PeriodicTimer(StateInterval);

        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
            {
                // 루프 안에서 잡는다. 여기서 예외가 빠져나가면 상태 파일이 갱신되지 않고,
                // 헬스체크가 서비스를 죽은 것으로 판정해 정상 동작 중인 컨슈머까지 재시작된다.
                try
                {
                    await WriteStateAsync("running").ConfigureAwait(false);

                    if (DateTimeOffset.UtcNow - lastPrune > PruneInterval)
                    {
                        lastPrune = DateTimeOffset.UtcNow;
                        using var scope = scopeFactory.CreateScope();
                        var store = scope.ServiceProvider.GetRequiredService<NotificationStore>();
                        var pruned = await store.PruneProcessedEventsAsync(stoppingToken).ConfigureAwait(false);
                        if (pruned > 0) logger.LogInformation("처리 기록 정리 {Count}건", pruned);
                    }
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "유지보수 주기 실패 — 루프 유지");
                }
            }
        }
        catch (OperationCanceledException) { /* 정상 종료 */ }

        await WriteStateAsync("stopped").ConfigureAwait(false);
    }

    /// <summary>
    /// 임시 파일에 쓰고 rename 한다.
    /// <para>
    /// 원자적 교체가 아니면 헬스체크가 반쯤 쓰인 파일을 읽고 파싱에 실패해, 정상인 서비스를
    /// 비정상으로 보고한다.
    /// </para>
    /// </summary>
    private async Task WriteStateAsync(string status)
    {
        var state = new
        {
            service = _options.ServiceName,
            environment = _options.AppEnv,
            status,
            startedAt = _startedAt,
            updatedAt = DateTimeOffset.UtcNow,
            received = metrics.Received.Value,
            processed = metrics.Processed.Value,
            created = metrics.Created.Value,
            aggregated = metrics.Aggregated.Value,
            duplicates = metrics.Duplicates.Value,
            skipped = metrics.Skipped.Value,
            rejected = metrics.Rejected.Value,
            failed = metrics.Failed.Value,
        };

        try
        {
            var directory = Path.GetDirectoryName(_options.StateFilePath);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);

            var temp = _options.StateFilePath + ".tmp";
            await File.WriteAllTextAsync(temp,
                JsonSerializer.Serialize(state, new JsonSerializerOptions { WriteIndented = true }))
                .ConfigureAwait(false);
            File.Move(temp, _options.StateFilePath, overwrite: true);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "상태 파일 기록 실패 path={Path}", _options.StateFilePath);
        }
    }
}
