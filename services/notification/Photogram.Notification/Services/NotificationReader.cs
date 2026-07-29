using Microsoft.EntityFrameworkCore;
using Photogram.Notification.Data;
using Photogram.Notification.Data.Entities;

namespace Photogram.Notification.Services;

/// <summary>알림 조회. 워커의 쓰기 경로와 같은 DbContext 를 쓰되 추적은 끈다.</summary>
public sealed class NotificationReader(NotificationDbContext db)
{
    /// <summary>한 번에 내려줄 최대 개수. 클라이언트가 큰 값을 보내도 여기서 잘린다.</summary>
    private const int MaxPageSize = 50;

    /// <summary>
    /// 알림 목록. 커서는 마지막 항목의 <c>UpdatedAt</c> 이다.
    /// <para>
    /// 정렬 기준이 <c>CreatedAt</c> 이 아니라 <c>UpdatedAt</c> 인 이유: 집계로 카운트가 오른
    /// 알림은 "방금 일어난 일" 이므로 위로 올라와야 한다. 생성 시각으로 정렬하면 새 반응이
    /// 붙어도 아래에 묻힌다.
    /// </para>
    /// </summary>
    public async Task<(IReadOnlyList<NotificationEntity> Items, string? NextCursor)> ListAsync(
        Guid recipientId, DateTimeOffset? cursor, int limit, CancellationToken ct)
    {
        var take = Math.Clamp(limit, 1, MaxPageSize);

        var query = db.Notifications.AsNoTracking()
            .Where(n => n.RecipientId == recipientId);

        if (cursor is not null)
        {
            query = query.Where(n => n.UpdatedAt < cursor.Value);
        }

        // 한 개 더 가져와 다음 페이지 유무를 판단한다. 별도 COUNT 는 같은 조건을 두 번
        // 스캔하게 만든다.
        var rows = await query
            .OrderByDescending(n => n.UpdatedAt)
            .Take(take + 1)
            .ToListAsync(ct)
            .ConfigureAwait(false);

        if (rows.Count <= take) return (rows, null);

        rows.RemoveAt(rows.Count - 1);
        return (rows, rows[^1].UpdatedAt.ToUniversalTime().ToString("O"));
    }

    /// <summary>미읽음 개수. 배지 표시용이라 상한을 둔다 — "99+" 를 넘는 정확한 수는 쓸모가 없다.</summary>
    public async Task<int> UnreadCountAsync(Guid recipientId, CancellationToken ct)
    {
        const int cap = 100;
        return await db.Notifications.AsNoTracking()
            .Where(n => n.RecipientId == recipientId && !n.IsRead)
            .Take(cap)
            .CountAsync(ct)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// 읽음 처리. <paramref name="ids"/> 가 비면 전체를 읽음으로 만든다.
    /// <para>
    /// 수신자 조건을 항상 함께 건다. id 만으로 갱신하면 남의 알림 id 를 넣어 상태를 바꿀 수 있다.
    /// </para>
    /// </summary>
    public async Task<int> MarkReadAsync(Guid recipientId, IReadOnlyCollection<Guid> ids, CancellationToken ct)
    {
        var query = db.Notifications.Where(n => n.RecipientId == recipientId && !n.IsRead);
        if (ids.Count > 0) query = query.Where(n => ids.Contains(n.Id));

        return await query
            .ExecuteUpdateAsync(s => s.SetProperty(n => n.IsRead, true), ct)
            .ConfigureAwait(false);
    }
}
