using Photogram.Notification.Services;
using Xunit;

namespace Photogram.Notification.Tests;

/// <summary>
/// UUIDv7 생성기.
/// <para>
/// 바이트 순서가 특히 위험하다. .NET 의 <c>Guid(byte[])</c> 는 앞 세 필드를 little-endian 으로
/// 읽으므로, big-endian 바이트를 그대로 넘기면 타임스탬프가 뒤집힌다. 형식은 멀쩡해 보이고
/// 정렬만 무작위가 되므로 인덱스가 파편화되는데 아무도 알아채지 못한다.
/// </para>
/// </summary>
public sealed class Uuid7Tests
{
    [Fact]
    public void 버전과_variant_비트가_설정된다()
    {
        for (var i = 0; i < 100; i++)
        {
            var id = Uuid7.NewGuid();
            Assert.True(Uuid7.IsVersion7(id), $"버전 7 이 아니다: {id}");
        }
    }

    [Fact]
    public void 시간순으로_정렬된다()
    {
        // v7 의 존재 이유. 이것이 깨지면 v4 를 쓰는 것과 같고, PK 인덱스가 파편화된다.
        var earlier = Uuid7.NewGuid(DateTimeOffset.FromUnixTimeMilliseconds(1_700_000_000_000));
        var later = Uuid7.NewGuid(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));

        Assert.True(string.CompareOrdinal(earlier.ToString(), later.ToString()) < 0,
            $"시간순 정렬 실패: {earlier} >= {later}");
    }

    [Fact]
    public void 같은_밀리초에도_고유하다()
    {
        var instant = DateTimeOffset.FromUnixTimeMilliseconds(1_750_000_000_000);
        var ids = new HashSet<Guid>();

        for (var i = 0; i < 10_000; i++)
        {
            Assert.True(ids.Add(Uuid7.NewGuid(instant)), "같은 밀리초에서 중복이 발생했다");
        }
    }

    [Fact]
    public void 타임스탬프가_문자열_표현에_반영된다()
    {
        // 앞 12자리(6바이트)가 밀리초여야 한다. 바이트 순서가 뒤집히면 같은 시각에 만든
        // 두 id 의 앞부분이 달라진다.
        var instant = DateTimeOffset.FromUnixTimeMilliseconds(1_750_000_000_000);
        var a = Uuid7.NewGuid(instant).ToString("N");
        var b = Uuid7.NewGuid(instant).ToString("N");

        Assert.Equal(a[..12], b[..12]);
    }

    [Fact]
    public void 연속_생성이_단조증가한다()
    {
        var ids = new List<string>();
        for (var i = 0; i < 200; i++)
        {
            ids.Add(Uuid7.NewGuid().ToString("N"));
            Thread.Sleep(1);
        }

        for (var i = 1; i < ids.Count; i++)
        {
            Assert.True(string.CompareOrdinal(ids[i - 1][..12], ids[i][..12]) <= 0,
                $"타임스탬프 구간이 역전됐다: {ids[i - 1]} > {ids[i]}");
        }
    }
}
