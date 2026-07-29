using Microsoft.EntityFrameworkCore;
using Photogram.Notification.Data.Entities;

namespace Photogram.Notification.Data;

/// <summary>
/// <c>notify</c> 스키마. 이 서비스가 단독 소유한다.
/// <para>
/// 다른 서비스의 테이블(core.user_data 등)을 참조하지 않으므로 FK 도 없다. 사용자 id 는
/// 값으로만 들고 있으며, 정합성은 이벤트 흐름으로 맞춘다 — FK 를 걸면 배포·마이그레이션
/// 순서가 서비스 간에 묶인다.
/// </para>
/// </summary>
public sealed class NotificationDbContext(DbContextOptions<NotificationDbContext> options)
    : DbContext(options)
{
    public DbSet<NotificationEntity> Notifications => Set<NotificationEntity>();
    public DbSet<ProcessedEvent> ProcessedEvents => Set<ProcessedEvent>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema("notify");

        modelBuilder.Entity<NotificationEntity>(entity =>
        {
            entity.ToTable("notification");
            entity.HasKey(e => e.Id);

            entity.Property(e => e.Preview).HasMaxLength(200).IsRequired();
            // enum 을 문자열로 저장한다. 정수로 저장하면 순서를 바꾸는 순간 기존 행의 의미가
            // 통째로 뒤바뀌는데, 그 사고는 에러 없이 조용히 일어난다.
            entity.Property(e => e.Kind).HasConversion<string>().HasMaxLength(24);

            // 알림함 조회: 수신자의 최신순. UpdatedAt 기준이어야 집계된 알림이 위로 올라온다.
            entity.HasIndex(e => new { e.RecipientId, e.UpdatedAt })
                  .HasDatabaseName("ix_notification_recipient_updated")
                  .IsDescending(false, true);

            // 미읽음 배지 카운트. 부분 인덱스로 읽은 알림을 인덱스에서 제외한다 —
            // 시간이 지나면 대부분이 읽음 상태라 전체 인덱스는 낭비다.
            entity.HasIndex(e => e.RecipientId)
                  .HasDatabaseName("ix_notification_unread")
                  .HasFilter("is_read = false");

            // 집계 조회: (수신자, 종류, 게시물) 조합으로 기존 알림을 찾는다.
            entity.HasIndex(e => new { e.RecipientId, e.Kind, e.PostId })
                  .HasDatabaseName("ix_notification_aggregate");
        });

        modelBuilder.Entity<ProcessedEvent>(entity =>
        {
            entity.ToTable("processed_event");
            entity.HasKey(e => e.EventId);
            entity.Property(e => e.EventType).HasMaxLength(64).IsRequired();

            // 보존 기간이 지난 행 정리용.
            entity.HasIndex(e => e.ProcessedAt).HasDatabaseName("ix_processed_event_at");
        });

        // 컬럼명을 snake_case 로 통일한다. 같은 DB 를 다른 언어 서비스가 들여다볼 때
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
            else
            {
                builder.Append(name[i]);
            }
        }
        return builder.ToString();
    }
}
