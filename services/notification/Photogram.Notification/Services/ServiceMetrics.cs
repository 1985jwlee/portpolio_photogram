namespace Photogram.Notification.Services;

/// <summary>스레드 안전 카운터 하나.</summary>
public sealed class Counter
{
    private long _value;
    public void Increment() => Interlocked.Increment(ref _value);
    public long Value => Interlocked.Read(ref _value);
}

/// <summary>
/// 서비스 메트릭.
/// <para>
/// 지표 선택에 의도가 있다: <c>Duplicates</c> 가 0 이면 중복 제거가 동작하지 않는 것이고
/// (리밸런스는 반드시 일어난다), <c>Aggregated</c> 대비 <c>Created</c> 비율은 집계 창이
/// 적절한지 알려준다. 단순 성공/실패 카운트만으로는 둘 다 보이지 않는다.
/// </para>
/// </summary>
public sealed class ServiceMetrics
{
    public Counter Received { get; } = new();
    public Counter Processed { get; } = new();
    public Counter Created { get; } = new();
    public Counter Aggregated { get; } = new();
    public Counter Duplicates { get; } = new();
    public Counter Skipped { get; } = new();
    public Counter Rejected { get; } = new();
    public Counter Failed { get; } = new();
}
