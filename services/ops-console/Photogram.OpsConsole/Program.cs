using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.EntityFrameworkCore;
using Photogram.OpsConsole.Data;
using Photogram.OpsConsole.Hubs;
using Photogram.OpsConsole.Services;

// 설정에 넣을 비밀번호 해시를 만드는 보조 명령.
//
//   docker compose run --rm ops-console hash-password '비밀번호'
//
// 별도 도구를 만들지 않는다. 해시 형식을 아는 곳이 앱과 도구 둘로 갈리면 언젠가
// 한쪽만 바뀌고, 그때 증상은 "비밀번호가 맞는데 로그인이 안 된다" 로 나타난다.
if (args is ["hash-password", var plaintext])
{
    Console.WriteLine(OperatorDirectory.HashPassword(plaintext));
    return 0;
}

var builder = WebApplication.CreateBuilder(args);

builder.Logging.ClearProviders();
builder.Logging.AddJsonConsole(o =>
{
    o.IncludeScopes = true;
    o.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ";
    o.UseUtcTimestamp = true;
});

var connectionString = builder.Configuration["Ops:DatabaseConnectionString"]
    ?? throw new InvalidOperationException("Ops__DatabaseConnectionString 이 설정되지 않았다");

builder.Services.AddDbContext<OpsDbContext>(db =>
{
    db.UseNpgsql(connectionString, npgsql =>
    {
        npgsql.EnableRetryOnFailure(maxRetryCount: 3, maxRetryDelay: TimeSpan.FromSeconds(5), errorCodesToAdd: null);
        npgsql.MigrationsHistoryTable("__migrations", "ops");
    });
});

builder.Services.AddRazorPages();
builder.Services.AddSignalR();
builder.Services.AddScoped<ModerationService>();
builder.Services.AddSingleton<OpsNotifier>();
builder.Services.AddSingleton<OperatorDirectory>();

// TLS 는 nginx 가 종단한다. 그 사실을 앱에 알려주지 않으면 ASP.NET Core 는 자기가 받은
// 평문 연결만 보고 스킴을 http 로 판단한다. 그러면 로그인 후 리다이렉트가 http:// 로 나가고,
// 운영에서 Secure 쿠키를 쓰는 순간 그 왕복에서 쿠키가 유실돼 로그인이 무한 반복된다.
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedFor;
    // 기본값은 루프백만 신뢰한다. 프록시는 도커 네트워크의 다른 컨테이너이므로
    // 그 목록을 비워 컨테이너 네트워크 안의 프록시를 신뢰한다 — 이 포트는 애초에
    // photogram 네트워크 밖으로 나가지 않는다(compose 가 host 로 게시하지 않는다).
    o.KnownIPNetworks.Clear();
    o.KnownProxies.Clear();
});

// 쿠키 인증. 운영 콘솔은 내부망 전용이라 자체 세션을 쓴다 — 서비스 API 의 JWT 와 권한 축을
// 섞으면 "운영자니까 남의 비공개 계정도 보이겠지" 같은 사고로 이어진다.
builder.Services
    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(options =>
    {
        options.Cookie.HttpOnly = true;
        options.Cookie.SecurePolicy = builder.Environment.IsProduction()
            ? CookieSecurePolicy.Always
            : CookieSecurePolicy.SameAsRequest;
        // 운영 콘솔은 외부 링크 진입이 없으므로 Strict 로 둔다. 서비스 웹과 달리 공유
        // URL 로 들어오는 흐름이 없어 Strict 의 불편이 발생하지 않는다.
        options.Cookie.SameSite = SameSiteMode.Strict;
        options.LoginPath = "/Login";
        options.AccessDeniedPath = "/Denied";
        options.ExpireTimeSpan = TimeSpan.FromHours(8);
        options.SlidingExpiration = true;
    });

builder.Services.AddAuthorization(options =>
{
    options.AddPolicy("Moderator", policy =>
        policy.RequireAuthenticatedUser().RequireRole("MODERATOR", "ADMIN"));

    // 인증을 기본값으로 둔다. 페이지마다 [Authorize] 를 붙이는 방식은 언젠가 한 곳을
    // 빠뜨리고, 그 페이지는 아무 경고 없이 공개된다.
    options.FallbackPolicy = options.GetPolicy("Moderator");
});

var app = builder.Build();

// 프록시 헤더를 가장 먼저 반영한다. 뒤에 두면 그 사이의 미들웨어가 원래 스킴·클라이언트 IP 를
// 모른 채 판단하고, 그 판단은 되돌릴 수 없다.
app.UseForwardedHeaders();

// 리버스 프록시가 이 앱을 서브패스(`/ops/`)에 붙인다. 그 사실을 앱이 알아야 한다.
//
// 모르면 Razor 의 `asp-page` 링크, 정적 파일 경로, SignalR 협상 URL 이 전부 루트 절대경로로
// 생성된다(`/css/site.css`, `/hubs/dashboard`). 그 경로들은 nginx 에서 서비스 웹으로
// 라우팅되므로 콘솔은 열리지만 **스타일이 빠지고 실시간 갱신이 조용히 죽는다** — 페이지
// 자체는 200 이라 헬스체크로는 잡히지 않는다.
//
// UsePathBase 는 파이프라인 맨 앞에 와야 한다. URL 을 만들거나 해석하는 미들웨어보다
// 뒤에 두면 그 미들웨어들이 프리픽스를 못 본 채로 동작한다.
//
// 프리픽스가 없는 요청은 그대로 통과한다. 컨테이너 헬스체크가 `/healthz` 를 직접 치는
// 경로가 이것이며, `/ops/healthz` 로도 같이 닿는다.
var pathBase = builder.Configuration["Ops:PathBase"];
if (!string.IsNullOrWhiteSpace(pathBase))
{
    app.UsePathBase(pathBase);
}

if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler("/Error");
    // 내부망 전용이지만 HSTS 는 켠다 — 리버스 프록시가 TLS 를 종단하더라도
    // 브라우저가 평문으로 되돌아가는 경로를 막는다.
    app.UseHsts();
}

app.UseStaticFiles();
app.UseRouting();
app.UseAuthentication();
app.UseAuthorization();

app.MapRazorPages();
app.MapHub<DashboardHub>("/hubs/dashboard");

// liveness. 의존성을 보지 않는다 — DB 순단에 재시작이 걸리면 장애가 커진다.
app.MapGet("/healthz", () => Results.Ok(new { status = "ok" })).AllowAnonymous();

// readiness. DB 를 본다. 실패하면 로드밸런서에서 빠질 뿐 프로세스는 살아 있다.
app.MapGet("/readyz", async (OpsDbContext db, CancellationToken ct) =>
{
    var ok = await db.Database.CanConnectAsync(ct);
    return ok ? Results.Ok(new { status = "ready" }) : Results.StatusCode(503);
}).AllowAnonymous();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<OpsDbContext>();
    var logger = scope.ServiceProvider.GetRequiredService<ILogger<Program>>();
    try
    {
        await db.Database.MigrateAsync();
        logger.LogInformation("마이그레이션 적용 완료");
    }
    catch (Exception ex)
    {
        // 스키마가 맞지 않는 채로 뜨면 심사 이력이 조용히 유실된다. 기동을 중단해
        // 배포가 실패로 드러나게 한다.
        logger.LogCritical(ex, "마이그레이션 실패 — 기동 중단");
        return 1;
    }
}

await app.RunAsync();
return 0;
