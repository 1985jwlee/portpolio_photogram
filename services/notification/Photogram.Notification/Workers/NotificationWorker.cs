using Confluent.Kafka;
using Google.Protobuf;
using Microsoft.Extensions.Options;
using Photogram.Contracts.V1;
using Photogram.Notification.Configuration;
using Photogram.Notification.Messaging;
using Photogram.Notification.Services;

namespace Photogram.Notification.Workers;

/// <summary>
/// Kafka 컨슈머 워커.
/// <para>
/// 실패 정책: 처리 → 안 되면 기록 → 오프셋 커밋. 커밋을 미루면 같은 독약 메시지를 영원히
/// 재처리하고 파티션이 전진하지 않아, 한 건을 살리려다 컨슈머 그룹 전체가 갇힌다.
/// </para>
/// </summary>
public sealed class NotificationWorker(
    IOptions<NotificationOptions> options,
    IServiceScopeFactory scopeFactory,
    RealtimePublisher realtime,
    ServiceMetrics metrics,
    ILogger<NotificationWorker> logger) : BackgroundService
{
    private readonly NotificationOptions _options = options.Value;

    /// <summary>봉투 스키마 버전. 파괴적 변경 시에만 올린다.</summary>
    private const uint SchemaVersion = 1;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var config = new ConsumerConfig
        {
            BootstrapServers = _options.KafkaBrokers,
            GroupId = _options.ConsumerGroup,
            AutoOffsetReset = AutoOffsetReset.Earliest,
            EnableAutoCommit = false,
            SessionTimeoutMs = 30_000,
        };

        using var consumer = new ConsumerBuilder<string, byte[]>(config)
            .SetErrorHandler((_, e) => logger.LogError("Kafka 오류 {Reason} (fatal={Fatal})", e.Reason, e.IsFatal))
            .Build();

        var topics = Topics.Subscriptions(_options.AppEnv);
        consumer.Subscribe(topics);
        logger.LogInformation("컨슈머 구독 topics={Topics} group={Group}",
            string.Join(", ", topics), _options.ConsumerGroup);

        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    // 짧은 타임아웃으로 폴링한다 — 종료 신호를 브로커 폴링이 끝날 때까지
                    // 기다리지 않기 위해서다.
                    var result = consumer.Consume(TimeSpan.FromMilliseconds(_options.PollIntervalMs));
                    if (result?.Message is null) continue;

                    metrics.Received.Increment();
                    await ProcessAsync(result, stoppingToken).ConfigureAwait(false);

                    consumer.Commit(result);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (ConsumeException ex)
                {
                    logger.LogError(ex, "Kafka 소비 실패");
                }
                catch (Exception ex)
                {
                    // 루프 안에서 잡는다. 여기서 빠져나가면 워커가 죽고 컨테이너는 살아 있어
                    // "프로세스는 정상인데 아무것도 처리하지 않는" 상태가 된다.
                    logger.LogError(ex, "예상치 못한 처리 오류 — 루프 유지");
                    metrics.Failed.Increment();
                }
            }
        }
        finally
        {
            // 명시적으로 닫아 파티션 할당을 반납한다. 없으면 세션 타임아웃까지 리밸런스가
            // 지연되어 재배포 시 알림이 그만큼 멈춘다.
            consumer.Close();
            logger.LogInformation("컨슈머 종료");
        }
    }

    private async Task ProcessAsync(ConsumeResult<string, byte[]> result, CancellationToken ct)
    {
        EventEnvelope envelope;
        try
        {
            envelope = EventEnvelope.Parser.ParseFrom(result.Message.Value);
        }
        catch (InvalidProtocolBufferException ex)
        {
            metrics.Rejected.Increment();
            logger.LogWarning(ex, "봉투 디코드 실패 — 폐기 topic={Topic}", result.Topic);
            return;
        }

        if (envelope.Meta is null || !Guid.TryParse(envelope.Meta.EventId, out var eventId))
        {
            metrics.Rejected.Increment();
            logger.LogWarning("event_id 가 유효하지 않다 — 폐기 topic={Topic}", result.Topic);
            return;
        }

        // 상위 버전은 처리하지 않는다. protobuf 는 모르는 필드를 조용히 무시하므로, 이 게이트가
        // 없으면 신버전 메시지가 "일부 필드가 빈" 정상 메시지처럼 처리된다.
        if (envelope.Meta.Version > SchemaVersion)
        {
            metrics.Rejected.Increment();
            logger.LogWarning("상위 버전 이벤트 — 처리하지 않음 version={Version} supported={Supported}",
                envelope.Meta.Version, SchemaVersion);
            return;
        }

        var draft = BuildDraft(envelope);
        if (draft is null)
        {
            // 알림 대상이 아니다(취소·자기 자신 등). 정상 경로이므로 조용히 넘어간다.
            metrics.Skipped.Increment();
            return;
        }

        using var scope = scopeFactory.CreateScope();
        var store = scope.ServiceProvider.GetRequiredService<NotificationStore>();

        // 중복 제거를 먼저 한다. 알림을 만든 뒤에 검사하면 그 사이 실패 시 중복이 남는다.
        if (!await store.TryClaimEventAsync(eventId, envelope.PayloadCase.ToString(), ct).ConfigureAwait(false))
        {
            metrics.Duplicates.Increment();
            logger.LogDebug("중복 이벤트 — 건너뜀 {EventId}", eventId);
            return;
        }

        var (entity, isNew) = await store.UpsertAsync(draft, ct).ConfigureAwait(false);
        await realtime.PublishAsync(entity, isNew, ct).ConfigureAwait(false);

        metrics.Processed.Increment();
        if (isNew) metrics.Created.Increment(); else metrics.Aggregated.Increment();
    }

    private static NotificationDraft? BuildDraft(EventEnvelope envelope) => envelope.PayloadCase switch
    {
        EventEnvelope.PayloadOneofCase.SocialFollowed => NotificationBuilder.FromFollow(envelope.SocialFollowed),
        EventEnvelope.PayloadOneofCase.EngagementLiked => NotificationBuilder.FromLike(envelope.EngagementLiked),
        EventEnvelope.PayloadOneofCase.EngagementCommented => NotificationBuilder.FromComment(envelope.EngagementCommented),
        EventEnvelope.PayloadOneofCase.NotificationRequested => NotificationBuilder.FromExplicit(envelope.NotificationRequested),
        _ => null,
    };
}
