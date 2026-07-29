namespace Photogram.Notification.Data.Entities;

/// <summary>알림 종류. contracts 의 <c>NotificationRequested.NotificationType</c> 과 이름이 일치해야 한다.</summary>
public enum NotificationKind
{
    Follow = 1,
    FollowRequest = 2,
    Like = 3,
    Comment = 4,
    CommentReply = 5,
    Mention = 6,
}

/// <summary>
/// 알림 행. notification-service 가 단독 소유하는 <c>notify</c> 스키마.
/// </summary>
public sealed class NotificationEntity
{
    public Guid Id { get; set; }

    /// <summary>알림을 받는 사용자.</summary>
    public Guid RecipientId { get; set; }

    public NotificationKind Kind { get; set; }

    /// <summary>가장 최근 행위자. 집계된 알림에서는 대표로 표시된다.</summary>
    public Guid ActorId { get; set; }

    public Guid? PostId { get; set; }
    public Guid? CommentId { get; set; }

    /// <summary>목록에 보여줄 짧은 본문. 원본을 다시 조회하지 않기 위한 비정규화다.</summary>
    public string Preview { get; set; } = string.Empty;

    /// <summary>
    /// 집계 횟수. "OO 외 N명" 의 N+1 이다.
    /// <para>
    /// 인기 게시물에 좋아요가 100개 달리면 알림도 100개가 된다. 그것을 그대로 보여주면
    /// 알림함이 한 게시물로 뒤덮여 나머지가 묻힌다.
    /// </para>
    /// </summary>
    public int AggregateCount { get; set; } = 1;

    public bool IsRead { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>집계 시 갱신된다. 정렬은 이 값 기준이어야 새 반응이 위로 올라온다.</summary>
    public DateTimeOffset UpdatedAt { get; set; }
}
