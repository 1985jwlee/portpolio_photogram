namespace Photogram.Notification.Messaging;

/// <summary>
/// contracts/topics.json 미러. <c>scripts/verify-contracts.sh</c> 가 드리프트를 CI 에서 잡는다.
/// 호출부에 토픽 문자열을 직접 적지 않는다 — 접미사를 손으로 붙이면 한 서비스가 두 환경에 걸친다.
/// </summary>
public static class Topics
{
    public const string PostCreated = "photogram.post.created";
    public const string PostDeleted = "photogram.post.deleted";
    public const string MediaUploaded = "photogram.media.uploaded";
    public const string MediaProcessed = "photogram.media.processed";
    public const string ImagingCompleted = "photogram.imaging.completed";
    public const string SocialFollowed = "photogram.social.followed";
    public const string SocialUnfollowed = "photogram.social.unfollowed";
    public const string EngagementLiked = "photogram.engagement.liked";
    public const string EngagementCommented = "photogram.engagement.commented";
    public const string NotificationRequested = "photogram.notification.requested";
    public const string PoiResolved = "photogram.poi.resolved";

    private const string DevelopmentSuffix = ".dev";

    /// <summary>환경 접미사를 붙인다. 구독은 반드시 이쪽을 경유한다.</summary>
    public static string Resolve(string baseTopic, string appEnv) =>
        string.Equals(appEnv, "production", StringComparison.OrdinalIgnoreCase)
            ? baseTopic
            : baseTopic + DevelopmentSuffix;

    /// <summary>접미사를 떼어 다중 토픽 컨슈머가 base 이름으로 분기할 수 있게 한다.</summary>
    public static string StripSuffix(string topic) =>
        topic.EndsWith(DevelopmentSuffix, StringComparison.Ordinal)
            ? topic[..^DevelopmentSuffix.Length]
            : topic;

    /// <summary>이 서비스가 구독하는 토픽. 알림을 만들어낼 수 있는 이벤트만 받는다.</summary>
    public static string[] Subscriptions(string appEnv) =>
    [
        Resolve(SocialFollowed, appEnv),
        Resolve(EngagementLiked, appEnv),
        Resolve(EngagementCommented, appEnv),
        Resolve(NotificationRequested, appEnv),
    ];

    /// <summary>
    /// Redis 실시간 채널. api 의 브리지가 <c>{prefix}:rt:user:*</c> 패턴으로 구독한다.
    /// 형식이 어긋나면 알림 행은 저장되는데 푸시만 조용히 사라진다.
    /// </summary>
    public static string RealtimeChannel(string prefix, Guid userId) => $"{prefix}:rt:user:{userId}";

    /// <summary>미읽음 배지 카운트 키. api 가 같은 키를 읽는다.</summary>
    public static string UnreadKey(string prefix, Guid userId) => $"{prefix}:unread:{userId}";
}
