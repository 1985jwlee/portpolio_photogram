using System.Text.Json;
using Microsoft.Extensions.Options;
using Photogram.Notification.Configuration;
using Photogram.Notification.Data.Entities;
using Photogram.Notification.Messaging;
using StackExchange.Redis;

namespace Photogram.Notification.Services;

/// <summary>
/// 실시간 전달 — Redis Pub/Sub 로 api 의 WS 게이트웨이에 넘긴다.
/// <para>
/// Kafka 가 아닌 이유: 연결되지 않은 클라이언트에게 푸시는 무의미하다. 알림 행은 이미
/// Postgres 에 커밋됐고 다음 조회에서 보인다. 이 마지막 한 홉에 Kafka 를 쓰면 아무도
/// 소비하지 않는 내구성과 사용자 수만큼의 파티션 문제를 함께 얻는다.
/// </para>
/// <para>
/// 전 과정이 best-effort 다. 실패해도 알림 자체는 이미 저장돼 있다.
/// </para>
/// </summary>
public sealed class RealtimePublisher : IAsyncDisposable
{
    private readonly Lazy<Task<IConnectionMultiplexer?>> _connection;
    private readonly NotificationOptions _options;
    private readonly ILogger<RealtimePublisher> _logger;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    public RealtimePublisher(IOptions<NotificationOptions> options, ILogger<RealtimePublisher> logger)
    {
        _options = options.Value;
        _logger = logger;

        // 지연 연결. 생성자에서 즉시 연결하면 Redis 가 늦게 뜨는 환경에서 서비스 기동 자체가
        // 실패한다 — 실시간 전달은 부가 기능이라 그 이유로 죽으면 안 된다.
        _connection = new Lazy<Task<IConnectionMultiplexer?>>(async () =>
        {
            try
            {
                var config = ConfigurationOptions.Parse(_options.RedisConnectionString);
                config.AbortOnConnectFail = false;   // 백그라운드에서 계속 재시도
                config.ConnectTimeout = 5000;
                config.ConnectRetry = 3;
                return await ConnectionMultiplexer.ConnectAsync(config).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Redis 연결 실패 — 실시간 전달은 비활성 상태로 동작한다");
                return null;
            }
        });
    }

    /// <summary>
    /// 알림을 수신자 채널로 발행하고 미읽음 배지를 갱신한다.
    /// <para>
    /// 미읽음 카운트를 같은 메시지에 실어 보낸다. 별도 조회를 시키면 알림 하나마다 클라이언트가
    /// 왕복을 한 번씩 더 한다.
    /// </para>
    /// </summary>
    public async Task PublishAsync(NotificationEntity notification, bool isNew, CancellationToken ct)
    {
        var mux = await _connection.Value.ConfigureAwait(false);
        if (mux?.IsConnected != true) return;

        try
        {
            var db = mux.GetDatabase();
            var prefix = _options.RedisKeyPrefix;

            long unread = 0;
            if (isNew)
            {
                // 신규일 때만 배지를 올린다. 집계된 알림은 이미 미읽음으로 세어져 있다.
                var unreadKey = Topics.UnreadKey(prefix, notification.RecipientId);
                unread = await db.StringIncrementAsync(unreadKey).ConfigureAwait(false);
                await db.KeyExpireAsync(unreadKey, TimeSpan.FromDays(7)).ConfigureAwait(false);
            }

            var payload = JsonSerializer.Serialize(new
            {
                topic = "ws.notification",
                payload = new
                {
                    id = notification.Id,
                    kind = notification.Kind.ToString(),
                    actorId = notification.ActorId,
                    postId = notification.PostId,
                    commentId = notification.CommentId,
                    preview = notification.Preview,
                    aggregateCount = notification.AggregateCount,
                    createdAt = notification.UpdatedAt,
                },
                unreadCount = isNew ? unread : (long?)null,
            }, JsonOptions);

            await db.PublishAsync(
                RedisChannel.Literal(Topics.RealtimeChannel(prefix, notification.RecipientId)),
                payload).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // best-effort. 알림 행은 이미 커밋됐고, 푸시를 놓친 클라이언트는 다음 조회에서 본다.
            _logger.LogWarning(ex, "실시간 발행 실패 recipient={Recipient}", notification.RecipientId);
        }
        _ = ct;
    }

    public async Task<bool> PingAsync()
    {
        try
        {
            var mux = await _connection.Value.ConfigureAwait(false);
            return mux?.IsConnected == true;
        }
        catch { return false; }
    }

    public async ValueTask DisposeAsync()
    {
        if (!_connection.IsValueCreated) return;
        var mux = await _connection.Value.ConfigureAwait(false);
        if (mux is not null) await mux.DisposeAsync().ConfigureAwait(false);
    }
}
