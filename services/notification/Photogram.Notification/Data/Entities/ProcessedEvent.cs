namespace Photogram.Notification.Data.Entities;

/// <summary>
/// 처리 완료 이벤트 기록 — 컨슈머측 중복 제거.
/// <para>
/// Kafka 는 at-least-once 다. 리밸런스가 배치 중간에 일어나면 같은 이벤트가 다시 온다.
/// 이 표가 없으면 리밸런스마다 중복 알림이 발생하고, 사용자는 같은 좋아요 알림을 두 번 본다.
/// </para>
/// <para>
/// PK 는 UUIDv7 이다. 시간순 정렬되므로 이 표가 커져도 인덱스가 파편화되지 않고, 보존 기간이
/// 지난 행을 시간 범위로 잘라낼 수 있다.
/// </para>
/// </summary>
public sealed class ProcessedEvent
{
    public Guid EventId { get; set; }
    public string EventType { get; set; } = string.Empty;
    public DateTimeOffset ProcessedAt { get; set; }
}
