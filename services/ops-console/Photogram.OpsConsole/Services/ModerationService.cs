using Microsoft.EntityFrameworkCore;
using Photogram.OpsConsole.Data;
using Photogram.OpsConsole.Data.Entities;
using Photogram.OpsConsole.Hubs;

namespace Photogram.OpsConsole.Services;

/// <summary>심사 큐 한 항목. 신고 건수로 묶어 보여준다.</summary>
public sealed record QueueItem(
    Guid TargetId,
    ReportTargetKind TargetKind,
    Guid TargetOwnerId,
    int ReportCount,
    ReportReason TopReason,
    string ContentSnapshot,
    DateTimeOffset FirstReportedAt);

/// <summary>
/// 신고 심사.
/// <para>
/// 신고를 건별이 아니라 <b>대상별로 묶어</b> 보여준다. 같은 게시물에 대한 신고 5건을 5번
/// 심사하게 하면 운영자가 같은 판단을 반복하고, 그 사이 판단이 갈리면 일관성이 깨진다.
/// </para>
/// </summary>
public sealed class ModerationService(
    OpsDbContext db,
    OpsNotifier notifier,
    ILogger<ModerationService> logger)
{
    /// <summary>
    /// 심사 큐. 신고가 많이 쌓인 순, 같으면 오래된 순.
    /// <para>
    /// 신고 건수 우선인 이유: 1건짜리와 20건짜리를 같은 순서로 처리하면 명백한 위반이
    /// 오래 방치된다. 동수일 때 오래된 것을 먼저 보는 것은 기아 방지다.
    /// </para>
    /// </summary>
    /// <remarks>
    /// 질의를 셋으로 나눈다. 하나로 쓰고 싶지만 EF Core 가 번역하지 못한다 — 그룹 프로젝션
    /// 안의 중첩 <c>GroupBy</c>(최빈 사유)와 <c>OrderBy().First()</c>(최초 스냅샷)가 SQL 로
    /// 내려가지 않고, 런타임에 <c>InvalidOperationException</c> 으로 터진다. 컴파일은 통과하므로
    /// 이 화면을 실제로 열어보기 전까지는 드러나지 않는다.
    /// <para>
    /// 클라이언트 평가(<c>AsEnumerable</c>)로 우회하지 않는다. 그러면 대기 중인 신고 전체가
    /// 메모리로 올라오고, 신고가 쌓일수록 이 화면만 조용히 느려진다.
    /// </para>
    /// </remarks>
    public async Task<IReadOnlyList<QueueItem>> ReadQueueAsync(int limit, CancellationToken ct)
    {
        // 1) 집계. 그룹 키 + COUNT/MIN 은 그대로 SQL 이 된다. 정렬·상한도 여기서 끝내
        //    이후 질의가 최대 limit 개 대상만 다루게 한다.
        var groups = await db.Reports
            .AsNoTracking()
            .Where(r => r.Status == ReportStatus.Pending)
            .GroupBy(r => new { r.TargetId, r.TargetKind, r.TargetOwnerId })
            .Select(g => new
            {
                g.Key.TargetId,
                g.Key.TargetKind,
                g.Key.TargetOwnerId,
                ReportCount = g.Count(),
                FirstReportedAt = g.Min(r => r.CreatedAt),
            })
            .OrderByDescending(x => x.ReportCount)
            .ThenBy(x => x.FirstReportedAt)
            .Take(limit)
            .ToListAsync(ct)
            .ConfigureAwait(false);

        if (groups.Count == 0)
        {
            return [];
        }

        var targetIds = groups.Select(g => g.TargetId).ToList();

        // 2) 최빈 사유. (대상, 사유) 로 묶으면 이것도 순수 집계라 번역된다.
        //    신고 사유가 갈리면 어떤 관점으로 볼지 판단이 달라지므로 대표값이 필요하다.
        var reasonCounts = await db.Reports
            .AsNoTracking()
            .Where(r => r.Status == ReportStatus.Pending && targetIds.Contains(r.TargetId))
            .GroupBy(r => new { r.TargetId, r.Reason })
            .Select(g => new { g.Key.TargetId, g.Key.Reason, Count = g.Count() })
            .ToListAsync(ct)
            .ConfigureAwait(false);

        var topReason = reasonCounts
            .GroupBy(x => x.TargetId)
            .ToDictionary(
                g => g.Key,
                // 동수면 열거값이 작은 쪽으로 고정한다. 임의로 두면 새로고침마다 사유가
                // 바뀌어 보이고, 운영자는 데이터가 바뀐 것으로 오해한다.
                g => g.OrderByDescending(x => x.Count).ThenBy(x => x.Reason).First().Reason);

        // 3) 최초 신고의 내용 스냅샷.
        //    1) 에서 얻은 최초 시각으로 좁힌다. 대상 id 로만 거르면 그 대상의 모든 신고 본문이
        //    올라오는데, 실제로 쓰는 것은 대상당 한 건뿐이다.
        var firstTimes = groups.Select(g => g.FirstReportedAt).Distinct().ToList();
        var snapshots = await db.Reports
            .AsNoTracking()
            .Where(r => r.Status == ReportStatus.Pending
                        && targetIds.Contains(r.TargetId)
                        && firstTimes.Contains(r.CreatedAt))
            .Select(r => new { r.TargetId, r.CreatedAt, r.ContentSnapshot })
            .ToListAsync(ct)
            .ConfigureAwait(false);

        var snapshotByTarget = snapshots
            .GroupBy(s => s.TargetId)
            .ToDictionary(g => g.Key, g => g.OrderBy(s => s.CreatedAt).First().ContentSnapshot);

        return
        [
            .. groups.Select(g => new QueueItem(
                g.TargetId,
                g.TargetKind,
                g.TargetOwnerId,
                g.ReportCount,
                topReason.GetValueOrDefault(g.TargetId, ReportReason.Other),
                snapshotByTarget.GetValueOrDefault(g.TargetId, string.Empty),
                g.FirstReportedAt)),
        ];
    }

    /// <summary>
    /// 조치를 적용하고 관련 신고를 일괄 종결한다.
    /// <para>
    /// 조치 기록과 신고 상태 갱신이 한 트랜잭션에 있어야 한다. 나뉘면 조치는 됐는데 신고가
    /// 대기로 남아 다른 운영자가 같은 건을 또 처리한다.
    /// </para>
    /// </summary>
    public async Task<int> ApplyAsync(
        Guid targetId, ModerationKind kind, Guid operatorId, string note, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct).ConfigureAwait(false);

        var now = DateTimeOffset.UtcNow;

        db.Actions.Add(new ModerationAction
        {
            Id = Guid.CreateVersion7(),
            Kind = kind,
            TargetId = targetId,
            OperatorId = operatorId,
            Note = note,
            CreatedAt = now,
        });

        // 대기 중인 신고만 종결한다. 이미 종결된 건을 다시 건드리면 처리자·처리시각이
        // 덮어써져 이력이 사라진다.
        var closed = await db.Reports
            .Where(r => r.TargetId == targetId && r.Status == ReportStatus.Pending)
            .ExecuteUpdateAsync(setters => setters
                .SetProperty(r => r.Status,
                    kind == ModerationKind.RestoreContent ? ReportStatus.Dismissed : ReportStatus.Actioned)
                .SetProperty(r => r.ReviewedBy, operatorId)
                .SetProperty(r => r.ReviewedAt, now), ct)
            .ConfigureAwait(false);

        db.AuditLogs.Add(new OpsAuditLog
        {
            Id = Guid.CreateVersion7(),
            OperatorId = operatorId,
            Action = $"moderation.{kind}",
            Detail = $"target={targetId} closedReports={closed} note={Truncate(note, 500)}",
            CreatedAt = now,
        });

        await db.SaveChangesAsync(ct).ConfigureAwait(false);
        await tx.CommitAsync(ct).ConfigureAwait(false);

        logger.LogInformation("조치 적용 kind={Kind} target={Target} operator={Operator} closed={Closed}",
            kind, targetId, operatorId, closed);

        // 커밋 이후에 알린다. 트랜잭션 안에서 알리면 롤백된 조치가 다른 운영자 화면에
        // 반영되고, 그 화면은 되돌릴 방법이 없다.
        await notifier.QueueChangedAsync(ct).ConfigureAwait(false);
        return closed;
    }

    /// <summary>운영자가 큐를 열람했다는 사실을 남긴다.</summary>
    public async Task LogViewAsync(Guid operatorId, string detail, CancellationToken ct)
    {
        db.AuditLogs.Add(new OpsAuditLog
        {
            Id = Guid.CreateVersion7(),
            OperatorId = operatorId,
            Action = "queue.view",
            Detail = Truncate(detail, 500),
            CreatedAt = DateTimeOffset.UtcNow,
        });
        await db.SaveChangesAsync(ct).ConfigureAwait(false);
    }

    private static string Truncate(string value, int max)
    {
        if (string.IsNullOrEmpty(value)) return string.Empty;
        return value.Length <= max ? value : string.Concat(value.AsSpan(0, max), "…");
    }
}
