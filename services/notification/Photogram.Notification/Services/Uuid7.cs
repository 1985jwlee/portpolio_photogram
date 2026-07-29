using System.Security.Cryptography;

namespace Photogram.Notification.Services;

/// <summary>
/// UUIDv7 생성기 — 48비트 밀리초 타임스탬프 + 74비트 난수.
/// <para>
/// .NET 은 아직 v7 을 기본 제공하지 않는다. v4(<c>Guid.NewGuid</c>)를 쓰면 삽입 위치가 매번
/// 흩어져 B-tree 인덱스가 파편화되고, 행 수가 늘수록 삽입과 조회가 함께 나빠진다. v7 은
/// 시간순이라 순차 삽입된다.
/// </para>
/// <para>
/// 이벤트 봉투의 <c>event_id</c> 와 같은 규격이어야 한다 — 중복 제거 표의 PK 로 쓰이기 때문이다.
/// </para>
/// </summary>
public static class Uuid7
{
    public static Guid NewGuid() => NewGuid(DateTimeOffset.UtcNow);

    /// <summary>테스트에서 타임스탬프 절반을 고정하기 위한 오버로드.</summary>
    public static Guid NewGuid(DateTimeOffset instant)
    {
        Span<byte> bytes = stackalloc byte[16];
        RandomNumberGenerator.Fill(bytes);

        // 상위 48비트: 유닉스 밀리초 (big-endian).
        var millis = instant.ToUnixTimeMilliseconds();
        bytes[0] = (byte)(millis >> 40);
        bytes[1] = (byte)(millis >> 32);
        bytes[2] = (byte)(millis >> 24);
        bytes[3] = (byte)(millis >> 16);
        bytes[4] = (byte)(millis >> 8);
        bytes[5] = (byte)millis;

        // 버전 7, variant RFC 4122. 이 비트가 없으면 형식상 UUID 가 아니고,
        // 버전을 검사하는 소비자가 거부한다.
        bytes[6] = (byte)((bytes[6] & 0x0F) | 0x70);
        bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);

        return FromBigEndian(bytes);
    }

    /// <summary>
    /// big-endian 바이트를 Guid 로 만든다.
    /// <para>
    /// .NET 의 <c>Guid(byte[])</c> 는 앞 세 필드를 little-endian 으로 읽는다. 그대로 넘기면
    /// 타임스탬프 바이트 순서가 뒤집혀 시간순 정렬이라는 v7 의 목적 자체가 사라진다 —
    /// 형식은 멀쩡해 보이고 정렬만 무작위가 되므로 발견이 늦다.
    /// </para>
    /// </summary>
    private static Guid FromBigEndian(ReadOnlySpan<byte> bytes)
    {
        Span<byte> reordered = stackalloc byte[16];
        bytes.CopyTo(reordered);

        (reordered[0], reordered[3]) = (bytes[3], bytes[0]);
        (reordered[1], reordered[2]) = (bytes[2], bytes[1]);
        (reordered[4], reordered[5]) = (bytes[5], bytes[4]);
        (reordered[6], reordered[7]) = (bytes[7], bytes[6]);

        return new Guid(reordered);
    }

    /// <summary>버전 비트를 확인한다. 소비자측 검증과 테스트에 쓴다.</summary>
    public static bool IsVersion7(Guid value)
    {
        Span<byte> bytes = stackalloc byte[16];
        value.TryWriteBytes(bytes);
        // little-endian 재배치를 되돌리면 버전 니블은 index 7 에 있다.
        return (bytes[7] & 0xF0) == 0x70;
    }
}
