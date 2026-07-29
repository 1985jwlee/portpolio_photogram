using Microsoft.EntityFrameworkCore;
using Photogram.Notification.Api;
using Photogram.Notification.Configuration;
using Photogram.Notification.Data;
using Photogram.Notification.Services;
using Photogram.Notification.Workers;

// 헬스체크 모드. 컨테이너 HEALTHCHECK 가 `--healthcheck` 로 호출한다.
// 상태 파일의 **신선도**를 본다 — 멈춘 프로세스도 파일은 남기므로 존재 확인만으로는
// "살아 있지만 아무것도 안 하는" 상태를 놓친다.
if (args.Contains("--healthcheck"))
{
    var path = Environment.GetEnvironmentVariable("Notification__StateFilePath")
               ?? "/msa-state/notification-service-state.json";
    var info = new FileInfo(path);
    var fresh = info.Exists && DateTime.UtcNow - info.LastWriteTimeUtc < TimeSpan.FromSeconds(90);
    return fresh ? 0 : 1;
}

// 워커에 조회 API 를 겸한다. notify 스키마 소유자가 조회도 서빙해야 api 가 남의 테이블을
// 읽지 않는다(ADR 0001).
var builder = WebApplication.CreateBuilder(args);

// 한 줄 = 하나의 JSON 객체. 자유 텍스트 로그는 수집기에 들어가는 순간 질의가 불가능해지고,
// 네 서비스에 걸친 요청을 상관관계로 묶어야 하는 시점에는 이미 필드를 추가할 수 없다.
builder.Logging.ClearProviders();
builder.Logging.AddJsonConsole(o =>
{
    o.IncludeScopes = true;
    o.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ";
    o.UseUtcTimestamp = true;
});

builder.Services.Configure<NotificationOptions>(
    builder.Configuration.GetSection(NotificationOptions.SectionName));

// 설정 검증을 기동 시점으로 당긴다. 조합이 잘못된 설정은 첫 메시지가 아니라 여기서 막아야
// 재시작 루프 없이 원인이 드러난다.
var options = new NotificationOptions();
builder.Configuration.GetSection(NotificationOptions.SectionName).Bind(options);
options.ValidateOrThrow();

builder.Services.AddDbContext<NotificationDbContext>(db =>
{
    db.UseNpgsql(options.DatabaseConnectionString, npgsql =>
    {
        // 일시적 오류만 재시도한다. 제약 위반 같은 영구 오류까지 재시도하면 실패를 늦게
        // 알게 될 뿐이다.
        npgsql.EnableRetryOnFailure(maxRetryCount: 3, maxRetryDelay: TimeSpan.FromSeconds(5), errorCodesToAdd: null);
        npgsql.MigrationsHistoryTable("__migrations", "notify");
    });
    // 워커는 쓰기 위주라 추적이 필요하다. 읽기 전용 질의는 개별적으로 AsNoTracking 한다.
});

builder.Services.AddScoped<NotificationStore>();
builder.Services.AddScoped<NotificationReader>();
builder.Services.AddSingleton<ServiceMetrics>();
builder.Services.AddSingleton<RealtimePublisher>();

builder.Services.AddHostedService<NotificationWorker>();
builder.Services.AddHostedService<MaintenanceWorker>();

// 종료 유예. 컨슈머가 현재 메시지를 끝내고 오프셋을 커밋할 시간을 준다.
// Build() 이후에 Configure 를 부르면 이미 만들어진 컨테이너에 반영되지 않는다.
builder.Services.Configure<HostOptions>(o =>
{
    o.ShutdownTimeout = TimeSpan.FromSeconds(25);
    // 워커 하나가 죽어도 호스트를 멈추지 않는다 — 유지보수 워커의 실패가 컨슈머까지
    // 끌어내리면 안 된다.
    o.BackgroundServiceExceptionBehavior = BackgroundServiceExceptionBehavior.Ignore;
});

// 루프백에만 바인딩한다. 조회 API 는 api 게이트웨이만 호출한다.
builder.WebHost.UseUrls($"http://0.0.0.0:{options.ReadApiPort}");

var host = builder.Build();
host.MapReadApi();

// 기동 시 마이그레이션을 적용한다. 단일 인스턴스 배포를 전제로 한 선택이며, 다중 인스턴스로
// 가면 배포 파이프라인의 별도 단계로 빼야 한다 — 동시 적용은 마이그레이션 이력을 깨뜨린다.
using (var scope = host.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<NotificationDbContext>();
    var logger = scope.ServiceProvider.GetRequiredService<ILogger<Program>>();
    try
    {
        await db.Database.MigrateAsync();
        logger.LogInformation("마이그레이션 적용 완료");
    }
    catch (Exception ex)
    {
        // 마이그레이션 실패는 치명적이다. 스키마가 맞지 않는 채로 동작하면 알림이 조용히
        // 유실되므로, 기동을 중단해 배포가 실패로 드러나게 한다.
        logger.LogCritical(ex, "마이그레이션 실패 — 기동 중단");
        return 1;
    }
}

await host.RunAsync();
return 0;
