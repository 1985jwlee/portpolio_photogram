using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Photogram.Notification.Data.Migrations
{
    /// <inheritdoc />
    public partial class InitialCreate : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.EnsureSchema(
                name: "notify");

            migrationBuilder.CreateTable(
                name: "notification",
                schema: "notify",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    recipient_id = table.Column<Guid>(type: "uuid", nullable: false),
                    kind = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: false),
                    actor_id = table.Column<Guid>(type: "uuid", nullable: false),
                    post_id = table.Column<Guid>(type: "uuid", nullable: true),
                    comment_id = table.Column<Guid>(type: "uuid", nullable: true),
                    preview = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    aggregate_count = table.Column<int>(type: "integer", nullable: false),
                    is_read = table.Column<bool>(type: "boolean", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_notification", x => x.id);
                });

            migrationBuilder.CreateTable(
                name: "processed_event",
                schema: "notify",
                columns: table => new
                {
                    event_id = table.Column<Guid>(type: "uuid", nullable: false),
                    event_type = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    processed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_processed_event", x => x.event_id);
                });

            migrationBuilder.CreateIndex(
                name: "ix_notification_aggregate",
                schema: "notify",
                table: "notification",
                columns: new[] { "recipient_id", "kind", "post_id" });

            migrationBuilder.CreateIndex(
                name: "ix_notification_recipient_updated",
                schema: "notify",
                table: "notification",
                columns: new[] { "recipient_id", "updated_at" },
                descending: new[] { false, true });

            migrationBuilder.CreateIndex(
                name: "ix_notification_unread",
                schema: "notify",
                table: "notification",
                column: "recipient_id",
                filter: "is_read = false");

            migrationBuilder.CreateIndex(
                name: "ix_processed_event_at",
                schema: "notify",
                table: "processed_event",
                column: "processed_at");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "notification",
                schema: "notify");

            migrationBuilder.DropTable(
                name: "processed_event",
                schema: "notify");
        }
    }
}
