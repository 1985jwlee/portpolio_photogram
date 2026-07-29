using Photogram.Contracts.V1;
using Photogram.Notification.Data.Entities;

namespace Photogram.Notification.Services;

/// <summary>알림으로 변환된 결과. 대상이 없으면 <c>null</c> 이다.</summary>
public sealed record NotificationDraft(
    Guid RecipientId,
    NotificationKind Kind,
    Guid ActorId,
    Guid? PostId,
    Guid? CommentId,
    string Preview);

/// <summary>
/// 도메인 이벤트 → 알림 초안 변환.
/// <para>
/// 순수 함수로 분리했다. 이 판정(누구에게 · 어떤 종류로 · 보낼지 말지)이 DB·Kafka 와 얽혀 있으면
/// 테스트에 인프라가 필요해지고, 결국 가장 실수하기 쉬운 부분이 검증되지 않은 채 남는다.
/// </para>
/// </summary>
public static class NotificationBuilder
{
    /// <summary>좋아요 이벤트를 변환한다. 취소이거나 자기 글이면 알림 없음.</summary>
    public static NotificationDraft? FromLike(EngagementLiked payload)
    {
        // 취소는 알림을 만들지 않는다. 같은 토픽으로 흘러오므로 여기서 걸러야 한다 —
        // 별도 토픽으로 나누면 좋아요/취소 순서가 파티션 간에 뒤집힐 수 있다.
        if (!payload.Liked) return null;

        if (!TryParse(payload.PostAuthorId, out var recipient)) return null;
        if (!TryParse(payload.ActorId, out var actor)) return null;

        // 자기 글에 자기가 누른 좋아요. api 가 이미 걸러내지만 여기서도 막는다 —
        // 이벤트를 직접 발행하는 경로가 늘어날 수 있고, 그때 다시 뚫린다.
        if (recipient == actor) return null;

        Guid? postId = TryParse(payload.PostId, out var p) ? p : null;
        return new NotificationDraft(recipient, NotificationKind.Like, actor, postId, null, string.Empty);
    }

    /// <summary>
    /// 댓글 이벤트를 변환한다.
    /// <para>
    /// 대댓글이면 수신자가 게시물 작성자가 아니라 <b>원댓글 작성자</b>다. 이것을 틀리면
    /// 대댓글 알림이 엉뚱한 사람에게 가고, 정작 답글을 받은 사람은 모른다.
    /// </para>
    /// </summary>
    public static NotificationDraft? FromComment(EngagementCommented payload)
    {
        if (!TryParse(payload.ActorId, out var actor)) return null;

        var isReply = payload.HasParentCommentId && !string.IsNullOrEmpty(payload.ParentCommentId);
        var recipientRaw = isReply && payload.HasParentAuthorId
            ? payload.ParentAuthorId
            : payload.PostAuthorId;

        if (!TryParse(recipientRaw, out var recipient)) return null;
        if (recipient == actor) return null;

        Guid? postId = TryParse(payload.PostId, out var p) ? p : null;
        Guid? commentId = TryParse(payload.CommentId, out var c) ? c : null;

        return new NotificationDraft(
            recipient,
            isReply ? NotificationKind.CommentReply : NotificationKind.Comment,
            actor, postId, commentId,
            Truncate(payload.Preview, 200));
    }

    /// <summary>
    /// 팔로우 이벤트를 변환한다.
    /// <para>
    /// PENDING 은 "팔로우 요청" 알림이다 — 비공개 계정 소유자가 승인해야 하므로 알려야 한다.
    /// ACCEPTED 와 같은 종류로 묶으면 승인 버튼을 띄울지 판단할 수 없다.
    /// </para>
    /// </summary>
    public static NotificationDraft? FromFollow(SocialFollowed payload)
    {
        if (!TryParse(payload.FolloweeId, out var recipient)) return null;
        if (!TryParse(payload.FollowerId, out var actor)) return null;
        if (recipient == actor) return null;

        var kind = payload.Status == FollowStatus.Pending
            ? NotificationKind.FollowRequest
            : NotificationKind.Follow;

        return new NotificationDraft(recipient, kind, actor, null, null, string.Empty);
    }

    /// <summary>명시 알림 요청. 도메인 이벤트에서 유도할 수 없는 경우의 통로다.</summary>
    public static NotificationDraft? FromExplicit(NotificationRequested payload)
    {
        if (!TryParse(payload.RecipientId, out var recipient)) return null;
        if (!TryParse(payload.ActorId, out var actor)) return null;

        var kind = payload.Type switch
        {
            NotificationRequested.Types.NotificationType.Follow => NotificationKind.Follow,
            NotificationRequested.Types.NotificationType.FollowRequest => NotificationKind.FollowRequest,
            NotificationRequested.Types.NotificationType.Like => NotificationKind.Like,
            NotificationRequested.Types.NotificationType.Comment => NotificationKind.Comment,
            NotificationRequested.Types.NotificationType.CommentReply => NotificationKind.CommentReply,
            NotificationRequested.Types.NotificationType.Mention => NotificationKind.Mention,
            // 알 수 없는 종류는 만들지 않는다. 기본값으로 떨어뜨리면 잘못된 종류의 알림이
            // 조용히 쌓이고, UI 는 그것을 어떻게 그릴지 모른다.
            _ => (NotificationKind?)null,
        };
        if (kind is null) return null;

        Guid? postId = payload.HasPostId && TryParse(payload.PostId, out var p) ? p : null;
        Guid? commentId = payload.HasCommentId && TryParse(payload.CommentId, out var c) ? c : null;

        return new NotificationDraft(recipient, kind.Value, actor, postId, commentId,
            Truncate(payload.Preview, 200));
    }

    /// <summary>
    /// 집계 대상인지 판정한다.
    /// <para>
    /// 좋아요·댓글은 한 게시물에 몰리므로 묶는다. 팔로우는 사람마다 별개 사건이라 묶지 않는다 —
    /// "OO 외 5명이 팔로우했습니다" 는 누가 팔로우했는지 확인할 방법을 없앤다.
    /// </para>
    /// </summary>
    public static bool IsAggregatable(NotificationKind kind) =>
        kind is NotificationKind.Like or NotificationKind.Comment;

    private static bool TryParse(string? value, out Guid result)
    {
        result = Guid.Empty;
        return !string.IsNullOrEmpty(value) && Guid.TryParse(value, out result);
    }

    /// <summary>
    /// 미리보기 절단. 문자가 아니라 텍스트 요소 단위로 자른다 — 이모지와 조합 문자가
    /// 중간에서 깨지지 않게 하기 위해서다. SNS 댓글은 이모지 비율이 높아 실제로 자주 걸린다.
    /// </summary>
    public static string Truncate(string? value, int maxElements)
    {
        if (string.IsNullOrEmpty(value)) return string.Empty;

        var normalised = System.Text.RegularExpressions.Regex.Replace(value.Trim(), @"\s+", " ");
        var enumerator = System.Globalization.StringInfo.GetTextElementEnumerator(normalised);

        var count = 0;
        var lastIndex = 0;
        while (enumerator.MoveNext())
        {
            count++;
            if (count > maxElements) return string.Concat(normalised.AsSpan(0, lastIndex), "…");
            lastIndex = enumerator.ElementIndex + enumerator.GetTextElement().Length;
        }
        return normalised;
    }
}
