namespace Photogram.OpsConsole.Data.Entities;

public enum ReportTargetKind { Post = 1, Comment = 2, User = 3 }

public enum ReportReason { Spam = 1, Harassment = 2, Nudity = 3, Violence = 4, Misinformation = 5, Other = 6 }

public enum ReportStatus { Pending = 1, Reviewing = 2, Actioned = 3, Dismissed = 4 }

public enum ModerationKind { HidePost = 1, DeletePost = 2, WarnUser = 3, SuspendUser = 4, RestoreContent = 5 }

/// <summary>사용자 신고.</summary>
public sealed class ContentReport
{
    public Guid Id { get; set; }

    public ReportTargetKind TargetKind { get; set; }
    public Guid TargetId { get; set; }
    /// <summary>대상 소유자. 사용자 단위로 신고 이력을 볼 때 쓴다.</summary>
    public Guid TargetOwnerId { get; set; }

    public Guid ReporterId { get; set; }
    public ReportReason Reason { get; set; }

    /// <summary>
    /// 신고 시점의 내용 스냅샷.
    /// <para>
    /// api 에 조회하지 않고 복사해 둔다. 원본이 삭제되면 무엇을 신고한 것인지 알 수 없어져
    /// 판단 자체가 불가능해지고, 심사 화면이 다른 서비스의 가용성에 묶이지도 않는다.
    /// </para>
    /// </summary>
    public string ContentSnapshot { get; set; } = string.Empty;

    public ReportStatus Status { get; set; } = ReportStatus.Pending;

    public Guid? ReviewedBy { get; set; }
    public DateTimeOffset? ReviewedAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>운영자가 취한 조치.</summary>
public sealed class ModerationAction
{
    public Guid Id { get; set; }

    /// <summary>근거가 된 신고. 신고 없이 선제 조치한 경우 null 이다.</summary>
    public Guid? ReportId { get; set; }

    public ModerationKind Kind { get; set; }
    public Guid TargetId { get; set; }
    public Guid OperatorId { get; set; }

    /// <summary>판단 근거. 비워두면 나중에 이의가 제기됐을 때 설명할 수 없다.</summary>
    public string Note { get; set; } = string.Empty;

    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>
/// 운영 감사 로그.
/// <para>
/// 조치 기록(<see cref="ModerationAction"/>)과 별개다. 조치는 "무엇을 했나" 이고 감사 로그는
/// "누가 무엇을 조회·시도했나" 다 — 권한 오남용은 조회 이력에서 드러난다.
/// </para>
/// </summary>
public sealed class OpsAuditLog
{
    public Guid Id { get; set; }
    public Guid OperatorId { get; set; }
    public string Action { get; set; } = string.Empty;
    public string Detail { get; set; } = string.Empty;
    public DateTimeOffset CreatedAt { get; set; }
}
