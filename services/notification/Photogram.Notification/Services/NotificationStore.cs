using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Photogram.Notification.Configuration;
using Photogram.Notification.Data;
using Photogram.Notification.Data.Entities;

namespace Photogram.Notification.Services;

/// <summary>알림 영속화 + 집계.</summary>
public sealed class NotificationStore(
    NotificationDbContext db,
    IOptions<NotificationOptions> options,
    ILogger<NotificationStore> logger)
{
    private readonly NotificationOptions _options = options.Value;

    /// <summary>
    /// 이벤트 처리 권한을 주장한다. 처음 보는 이벤트면 <c>true</c>.
    /// <para>
    /// INSERT 성공 여부가 곧 답이다. SELECT 후 INSERT 는 리밸런스로 두 컨슈머가 같은 이벤트를
    /// 잡았을 때 둘 다 통과한다.
    /// </para>
    /// </summary>
    public async Task<bool> TryClaimEventAsync(Guid eventId, string eventType, CancellationToken ct)
    {
        db.ProcessedEvents.Add(new ProcessedEvent
        {
            EventId = eventId,
            EventType = eventType,
            ProcessedAt = DateTimeOffset.UtcNow,
        });

        try
        {
            await db.SaveChangesAsync(ct).ConfigureAwait(false);
            return true;
        }
        catch (DbUpdateException ex) when (IsUniqueViolation(ex))
        {
            // 이미 처리된 이벤트다. 추적 상태를 되돌려야 이후 SaveChanges 가 같은 행을
            // 다시 넣으려 시도하지 않는다.
            db.ChangeTracker.Clear();
            return false;
        }
    }

    /// <summary>
    /// 알림을 저장하거나 기존 알림에 집계한다.
    /// <para>
    /// 집계 창 안에 같은 (수신자, 종류, 게시물) 알림이 있으면 카운트를 올리고 시각을 갱신한다.
    /// 새 행을 만들면 인기 게시물 하나가 알림함을 통째로 뒤덮는다.
    /// </para>
    /// <returns>저장된 알림과 신규 여부. 신규일 때만 미읽음 배지를 올린다.</returns>
    /// </summary>
    public async Task<(NotificationEntity Entity, bool IsNew)> UpsertAsync(NotificationDraft draft, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;

        if (NotificationBuilder.IsAggregatable(draft.Kind) && draft.PostId is not null)
        {
            var since = now.AddMinutes(-_options.AggregationWindowMinutes);

            var existing = await db.Notifications
                .Where(n => n.RecipientId == draft.RecipientId
                         && n.Kind == draft.Kind
                         && n.PostId == draft.PostId
                         && n.UpdatedAt >= since)
                .OrderByDescending(n => n.UpdatedAt)
                .FirstOrDefaultAsync(ct)
                .ConfigureAwait(false);

            if (existing is not null)
            {
                existing.AggregateCount += 1;
                // 대표 행위자를 가장 최근 사람으로 바꾼다. "OO 외 N명" 의 OO 가 가장 최근이어야
                // 사용자가 방금 일어난 일로 인식한다.
                existing.ActorId = draft.ActorId;
                existing.UpdatedAt = now;
                // 이미 읽은 알림에 새 반응이 붙으면 다시 미읽음으로 돌린다.
                existing.IsRead = false;

                await db.SaveChangesAsync(ct).ConfigureAwait(false);
                logger.LogDebug("알림 집계 {Id} count={Count}", existing.Id, existing.AggregateCount);
                return (existing, false);
            }
        }

        var entity = new NotificationEntity
        {
            // UUIDv7. 시간순 정렬되므로 알림함 조회 인덱스가 파편화되지 않는다.
            Id = Uuid7.NewGuid(),
            RecipientId = draft.RecipientId,
            Kind = draft.Kind,
            ActorId = draft.ActorId,
            PostId = draft.PostId,
            CommentId = draft.CommentId,
            Preview = draft.Preview,
            AggregateCount = 1,
            IsRead = false,
            CreatedAt = now,
            UpdatedAt = now,
        };

        db.Notifications.Add(entity);
        await db.SaveChangesAsync(ct).ConfigureAwait(false);
        return (entity, true);
    }

    /// <summary>보존 기간이 지난 처리 기록을 정리한다.</summary>
    public async Task<int> PruneProcessedEventsAsync(CancellationToken ct)
    {
        var cutoff = DateTimeOffset.UtcNow.AddDays(-_options.ProcessedEventRetentionDays);
        // ExecuteDelete 는 엔티티를 메모리로 가져오지 않는다. 수십만 행을 추적 상태로
        // 올리면 GC 압력만 만들고 삭제는 어차피 서버에서 일어난다.
        return await db.ProcessedEvents
            .Where(e => e.ProcessedAt < cutoff)
            .ExecuteDeleteAsync(ct)
            .ConfigureAwait(false);
    }

    /// <summary>Postgres 23505 = unique_violation. 메시지 문자열 매칭은 로케일에 따라 깨진다.</summary>
    private static bool IsUniqueViolation(DbUpdateException ex) =>
        ex.InnerException is Npgsql.PostgresException { SqlState: "23505" };
}
