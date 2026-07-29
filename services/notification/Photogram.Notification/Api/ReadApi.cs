using Microsoft.Extensions.Options;
using Photogram.Notification.Configuration;
using Photogram.Notification.Data.Entities;
using Photogram.Notification.Services;

namespace Photogram.Notification.Api;

/// <summary>
/// 알림 조회 API — 내부 전용.
/// <para>
/// notify 스키마는 이 서비스가 단독 소유한다(ADR 0001). api 가 그 테이블을 직접 읽으면
/// 경계가 무너지므로, 소유자가 조회를 서빙하고 api 는 그 앞의 게이트웨이로만 선다.
/// </para>
/// <para>
/// 인증은 공유 키 한 겹이다. 이 포트는 컨테이너 네트워크 밖으로 나가지 않으며, 사용자
/// 인증·인가는 api 의 authguard 가 이미 끝낸 상태로 <c>recipientId</c> 만 넘어온다.
/// 여기서 JWT 를 다시 검증하면 서명 키가 두 언어에 복제된다.
/// </para>
/// </summary>
public static class ReadApi
{
    private const string KeyHeader = "X-Internal-Key";

    public static void MapReadApi(this WebApplication app)
    {
        var group = app.MapGroup("/internal/notifications");

        group.AddEndpointFilter(async (context, next) =>
        {
            var options = context.HttpContext.RequestServices
                .GetRequiredService<IOptions<NotificationOptions>>().Value;

            var provided = context.HttpContext.Request.Headers[KeyHeader].ToString();

            // 길이·내용이 모두 같아야 통과한다. 고정시간 비교로 타이밍 차를 없앤다.
            var expected = System.Text.Encoding.UTF8.GetBytes(options.InternalApiKey);
            var actual = System.Text.Encoding.UTF8.GetBytes(provided);
            if (expected.Length != actual.Length ||
                !System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(expected, actual))
            {
                return Results.StatusCode(StatusCodes.Status401Unauthorized);
            }

            return await next(context);
        });

        group.MapGet("/", async (
            Guid recipientId, string? cursor, int? limit,
            NotificationReader reader, CancellationToken ct) =>
        {
            DateTimeOffset? parsed = null;
            if (!string.IsNullOrEmpty(cursor))
            {
                // 커서가 깨졌으면 첫 페이지로 되돌리지 않고 거절한다. 조용히 처음으로
                // 돌아가면 무한 스크롤이 같은 구간을 영원히 반복한다.
                if (!DateTimeOffset.TryParse(cursor, null,
                        System.Globalization.DateTimeStyles.RoundtripKind, out var value))
                {
                    return Results.BadRequest(new { error = "커서 형식이 올바르지 않다" });
                }
                parsed = value;
            }

            var (items, next) = await reader.ListAsync(recipientId, parsed, limit ?? 20, ct);
            return Results.Ok(new
            {
                items = items.Select(ToDto),
                nextCursor = next,
            });
        });

        group.MapGet("/unread-count", async (Guid recipientId, NotificationReader reader, CancellationToken ct) =>
            Results.Ok(new { count = await reader.UnreadCountAsync(recipientId, ct) }));

        group.MapPost("/read", async (MarkReadRequest body, NotificationReader reader, CancellationToken ct) =>
            Results.Ok(new { updated = await reader.MarkReadAsync(body.RecipientId, body.Ids ?? [], ct) }));
    }

    /// <summary>
    /// 엔티티를 그대로 내보내지 않는다. 열 추가가 곧 API 변경이 되고, 내부 전용 컬럼이
    /// 실수로 노출된다.
    /// </summary>
    private static object ToDto(NotificationEntity n) => new
    {
        id = n.Id,
        kind = n.Kind.ToString().ToUpperInvariant() switch
        {
            "FOLLOWREQUEST" => "FOLLOW_REQUEST",
            "COMMENTREPLY" => "COMMENT_REPLY",
            var other => other,
        },
        actorId = n.ActorId,
        postId = n.PostId,
        commentId = n.CommentId,
        preview = n.Preview,
        aggregateCount = n.AggregateCount,
        isRead = n.IsRead,
        createdAt = n.CreatedAt.ToUniversalTime().ToString("O"),
        updatedAt = n.UpdatedAt.ToUniversalTime().ToString("O"),
    };

    public sealed record MarkReadRequest(Guid RecipientId, List<Guid>? Ids);
}
