namespace Photogram.Notification.Configuration;

/// <summary>
/// 서비스 설정. 환경변수 <c>Notification__*</c> 로 바인딩된다.
/// <para>
/// IOptions 로 주입해 클래스마다 IConfiguration 을 직접 읽지 않게 한다. 직접 읽으면 어떤 키가
/// 실제로 쓰이는지 전수 조사해야만 알 수 있고, 오타는 기본값으로 조용히 넘어간다.
/// </para>
/// </summary>
public sealed class NotificationOptions
{
    public const string SectionName = "Notification";

    public string AppEnv { get; set; } = "development";
    public string ServiceName { get; set; } = "notification-service";

    public string KafkaBrokers { get; set; } = string.Empty;
    public string ConsumerGroup { get; set; } = "photogram-notification";

    public string DatabaseConnectionString { get; set; } = string.Empty;
    public string RedisConnectionString { get; set; } = "127.0.0.1:6379";

    /// <summary>한 번의 폴링에서 처리할 최대 메시지 수.</summary>
    public int MaxBatchSize { get; set; } = 50;

    /// <summary>컨슈머 폴링 주기. 짧으면 CPU 를, 길면 알림 지연을 낸다.</summary>
    public int PollIntervalMs { get; set; } = 500;

    /// <summary>
    /// 같은 대상·종류의 알림을 묶는 창(분).
    /// <para>
    /// 인기 게시물에 좋아요가 100개 달리면 알림도 100개가 된다. 이 창 안의 같은 종류는
    /// 하나로 합쳐 "OO 외 99명이 좋아합니다" 로 보여준다.
    /// </para>
    /// </summary>
    public int AggregationWindowMinutes { get; set; } = 60;

    /// <summary>처리 완료 이벤트 기록의 보존 기간(일). 지나면 정리 대상이다.</summary>
    public int ProcessedEventRetentionDays { get; set; } = 7;

    public string StateFilePath { get; set; } = "/msa-state/notification-service-state.json";

    /// <summary>내부 조회 API 포트. 컨테이너 네트워크 밖으로 공개하지 않는다.</summary>
    public int ReadApiPort { get; set; } = 8300;

    /// <summary>
    /// api 게이트웨이만 조회 API 를 호출하도록 하는 공유 키.
    /// <para>
    /// 사용자 JWT 를 여기서 다시 검증하지 않는 대신이다. 검증을 복제하면 서명 키가 두 언어에
    /// 흩어지고, 한쪽만 회전됐을 때 조용히 갈라진다.
    /// </para>
    /// </summary>
    public string InternalApiKey { get; set; } = string.Empty;

    /// <summary>
    /// 기동 시 1회 검증. 조합이 잘못된 설정은 첫 메시지가 아니라 여기서 막는다.
    /// </summary>
    public void ValidateOrThrow()
    {
        var problems = new List<string>();

        if (string.IsNullOrWhiteSpace(KafkaBrokers))
            problems.Add($"{SectionName}__KafkaBrokers 가 비어 있다");
        if (string.IsNullOrWhiteSpace(DatabaseConnectionString))
            problems.Add($"{SectionName}__DatabaseConnectionString 이 비어 있다");
        if (MaxBatchSize < 1)
            problems.Add($"{SectionName}__MaxBatchSize 는 1 이상이어야 한다");
        if (AggregationWindowMinutes < 0)
            problems.Add($"{SectionName}__AggregationWindowMinutes 는 음수일 수 없다");
        // 빈 키를 허용하면 헤더를 안 보내는 요청이 전부 통과한다 — 인증이 사실상 꺼진다.
        if (InternalApiKey.Length < 16)
            problems.Add($"{SectionName}__InternalApiKey 는 16자 이상이어야 한다");

        if (problems.Count > 0)
        {
            throw new InvalidOperationException(
                $"설정이 올바르지 않다:{Environment.NewLine}  - {string.Join($"{Environment.NewLine}  - ", problems)}");
        }
    }

    public bool IsProduction => string.Equals(AppEnv, "production", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Redis 키 접두사. api·feed-service 와 같은 규칙이어야 한다 — 다르면 여기서 발행하는
    /// 실시간 채널을 api 의 브리지가 구독하지 못한다.
    /// </summary>
    public string RedisKeyPrefix => IsProduction ? "photogram" : "photogram.dev";
}
