using Microsoft.EntityFrameworkCore;
using Photogram.OpsConsole.Data.Entities;

namespace Photogram.OpsConsole.Data;

/// <summary>
/// <c>ops</c> 스키마 — 운영 콘솔이 단독 소유한다.
/// <para>
/// 신고·제재·감사 로그만 담는다. 사용자·게시물 원본은 api 가 소유하므로 여기서는 id 만
/// 참조하고, 화면에 필요한 최소 정보는 신고 시점에 스냅샷으로 복사한다 — 원본이 삭제돼도
/// 신고 이력은 남아야 하기 때문이다.
/// </para>
/// </summary>
public sealed class OpsDbContext(DbContextOptions<OpsDbContext> options) : DbContext(options)
{
    public DbSet<ContentReport> Reports => Set<ContentReport>();
    public DbSet<ModerationAction> Actions => Set<ModerationAction>();
    public DbSet<OpsAuditLog> AuditLogs => Set<OpsAuditLog>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema("ops");

        modelBuilder.Entity<ContentReport>(entity =>
        {
            entity.ToTable("content_report");
            entity.HasKey(e => e.Id);

            entity.Property(e => e.Status).HasConversion<string>().HasMaxLength(24);
            entity.Property(e => e.Reason).HasConversion<string>().HasMaxLength(32);
            entity.Property(e => e.TargetKind).HasConversion<string>().HasMaxLength(16);
            entity.Property(e => e.ContentSnapshot).HasMaxLength(2000);

            // 처리 대기 큐. 부분 인덱스라 처리 완료분이 인덱스에 남지 않는다 —
            // 시간이 지나면 대부분이 완료 상태다.
            entity.HasIndex(e => e.CreatedAt)
                  .HasDatabaseName("ix_report_pending")
                  .HasFilter("status = 'Pending'");

            // 같은 대상에 대한 신고를 모아 보기 위한 인덱스. 신고 5건이 쌓인 게시물은
            // 1건짜리보다 먼저 봐야 한다.
            entity.HasIndex(e => new { e.TargetKind, e.TargetId });

            // 같은 사람이 같은 대상을 반복 신고하는 것을 막는다. 애플리케이션 검사로 두면
            // 동시 요청이 둘 다 통과한다.
            entity.HasIndex(e => new { e.ReporterId, e.TargetKind, e.TargetId }).IsUnique();
        });

        modelBuilder.Entity<ModerationAction>(entity =>
        {
            entity.ToTable("moderation_action");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Kind).HasConversion<string>().HasMaxLength(24);
            entity.Property(e => e.Note).HasMaxLength(1000);

            entity.HasIndex(e => new { e.TargetId, e.CreatedAt });
            entity.HasIndex(e => e.ReportId);
        });

        modelBuilder.Entity<OpsAuditLog>(entity =>
        {
            entity.ToTable("audit_log");
            entity.HasKey(e => e.Id);
            entity.Property(e => e.Action).HasMaxLength(64).IsRequired();
            entity.Property(e => e.Detail).HasMaxLength(2000);

            // 감사 로그 조회는 항상 시간 범위가 붙는다.
            entity.HasIndex(e => e.CreatedAt);
            entity.HasIndex(e => new { e.OperatorId, e.CreatedAt });
        });

        // 컬럼명을 snake_case 로 통일한다 — 같은 DB 를 다른 언어 서비스가 들여다볼 때
        // PascalCase 컬럼은 매번 따옴표가 필요해 실수를 부른다.
        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            foreach (var property in entityType.GetProperties())
            {
                property.SetColumnName(ToSnakeCase(property.Name));
            }
        }
    }

    private static string ToSnakeCase(string name)
    {
        var builder = new System.Text.StringBuilder(name.Length + 8);
        for (var i = 0; i < name.Length; i++)
        {
            if (char.IsUpper(name[i]))
            {
                if (i > 0) builder.Append('_');
                builder.Append(char.ToLowerInvariant(name[i]));
            }
            else builder.Append(name[i]);
        }
        return builder.ToString();
    }
}
