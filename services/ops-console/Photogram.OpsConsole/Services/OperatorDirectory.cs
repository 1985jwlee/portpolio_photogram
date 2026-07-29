using System.Security.Cryptography;
using System.Text;

namespace Photogram.OpsConsole.Services;

/// <summary>
/// 운영자 계정 목록과 비밀번호 검증.
/// <para>
/// 계정을 <c>ops</c> 스키마가 아니라 설정에서 읽는다. 운영자 계정은 서비스 데이터가 아니라
/// 배포 자격증명에 가깝다 — 서비스 DB 가 손상되거나 마이그레이션이 실패한 상황에서도
/// 콘솔에는 들어갈 수 있어야 하는데, 계정이 그 DB 안에 있으면 정확히 그때 잠긴다.
/// </para>
/// <para>
/// 사용자 계정(<c>core.user_data</c>)과도 분리한다. 운영 권한을 서비스 권한과 같은 축에 두면
/// "운영자니까 남의 비공개 계정도 보이겠지" 같은 판단이 언젠가 코드에 들어온다.
/// </para>
/// </summary>
public sealed class OperatorDirectory
{
    /// <summary>PBKDF2 반복 횟수. OWASP 2023 권고(HMAC-SHA256 기준 210,000)를 따른다.</summary>
    private const int Iterations = 210_000;
    private const int SaltBytes = 16;
    private const int HashBytes = 32;

    private readonly IReadOnlyList<OperatorAccount> _accounts;
    private readonly ILogger<OperatorDirectory> _logger;

    public OperatorDirectory(IConfiguration configuration, ILogger<OperatorDirectory> logger)
    {
        _logger = logger;
        _accounts = configuration.GetSection("Ops:Operators").Get<List<OperatorAccount>>() ?? [];

        if (_accounts.Count == 0)
        {
            // 기동을 막지는 않는다. 콘솔이 뜨지 않으면 원인을 볼 화면조차 없어진다.
            // 대신 로그인 시도가 전부 실패할 것이라는 사실을 기동 시점에 알린다.
            _logger.LogWarning(
                "운영자 계정이 하나도 설정되지 않았다 — 로그인이 전부 거부된다. " +
                "Ops__Operators__0__* 환경변수를 확인한다");
        }
    }

    /// <summary>
    /// 자격증명을 검증하고 성공하면 계정을 돌려준다.
    /// <para>
    /// 사용자명이 없을 때도 더미 해시로 검증을 끝까지 수행한다. 즉시 반환하면 응답 시간
    /// 차이로 "이 사용자명은 존재한다" 가 새어 나가고, 그것만으로 대상 목록이 좁혀진다.
    /// </para>
    /// </summary>
    public OperatorAccount? Verify(string username, string password)
    {
        var account = _accounts.FirstOrDefault(
            a => string.Equals(a.Username, username, StringComparison.OrdinalIgnoreCase));

        var hash = account?.PasswordHash ?? DummyHash;
        var matched = VerifyHash(password, hash);

        return matched && account is not null ? account : null;
    }

    /// <summary>
    /// 설정 파일에 넣을 해시 문자열을 만든다. <c>dotnet run -- hash-password &lt;비밀번호&gt;</c> 로 쓴다.
    /// <para>
    /// 형식은 <c>pbkdf2:&lt;반복&gt;:&lt;salt&gt;:&lt;hash&gt;</c> 다. 반복 횟수를 문자열에 담아두면
    /// 나중에 이 값을 올려도 기존 해시가 그대로 검증된다 — 담지 않으면 상수를 바꾸는 순간
    /// 모든 운영자가 로그인하지 못하고, 원인은 코드 diff 를 봐야만 드러난다.
    /// </para>
    /// <para>
    /// 구분자가 관례적인 <c>$</c> 가 아니라 <c>:</c> 인 이유는 전달 경로에 있다. 이 값은
    /// <c>.env</c> → docker compose → 환경변수로 흐르는데, compose 는 <c>$</c> 를 변수 참조로
    /// 해석해 <c>$210000</c> 같은 조각을 빈 문자열로 치환해 버린다. 그러면 해시가 조용히
    /// 망가진 채 주입되고, 증상은 "비밀번호가 맞는데 로그인이 안 된다" 로만 나타난다.
    /// base64 알파벳에는 <c>:</c> 가 없으므로 모호해지지 않는다.
    /// </para>
    /// </summary>
    public static string HashPassword(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(SaltBytes);
        var hash = Rfc2898DeriveBytes.Pbkdf2(
            Encoding.UTF8.GetBytes(password), salt, Iterations, HashAlgorithmName.SHA256, HashBytes);

        return $"pbkdf2:{Iterations}:{Convert.ToBase64String(salt)}:{Convert.ToBase64String(hash)}";
    }

    private static bool VerifyHash(string password, string encoded)
    {
        var parts = encoded.Split(':');
        if (parts.Length != 4 || parts[0] != "pbkdf2" || !int.TryParse(parts[1], out var iterations))
        {
            return false;
        }

        byte[] salt, expected;
        try
        {
            salt = Convert.FromBase64String(parts[2]);
            expected = Convert.FromBase64String(parts[3]);
        }
        catch (FormatException)
        {
            return false;
        }

        var actual = Rfc2898DeriveBytes.Pbkdf2(
            Encoding.UTF8.GetBytes(password), salt, iterations, HashAlgorithmName.SHA256, expected.Length);

        // 고정시간 비교. 바이트 단위로 조기 반환하면 앞자리부터 한 바이트씩 맞춰 나갈 수 있다.
        return CryptographicOperations.FixedTimeEquals(actual, expected);
    }

    /// <summary>존재하지 않는 사용자명에 쓸 더미. 형식이 유효해야 검증이 실제로 수행된다.</summary>
    private static readonly string DummyHash = HashPassword(Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
}

/// <summary>설정에서 바인딩되는 운영자 계정.</summary>
public sealed class OperatorAccount
{
    /// <summary>감사 로그의 행위자 식별자. 계정마다 고정된 GUID 여야 이력이 이어진다.</summary>
    public Guid Id { get; set; }

    public string Username { get; set; } = string.Empty;

    /// <summary><c>pbkdf2$반복$salt$hash</c>. 평문을 두지 않는다.</summary>
    public string PasswordHash { get; set; } = string.Empty;

    /// <summary><c>MODERATOR</c> 또는 <c>ADMIN</c>. 인가 정책이 이 값을 본다.</summary>
    public string Role { get; set; } = "MODERATOR";

    /// <summary>화면에 표시할 이름. 비어 있으면 사용자명을 쓴다.</summary>
    public string? DisplayName { get; set; }
}
