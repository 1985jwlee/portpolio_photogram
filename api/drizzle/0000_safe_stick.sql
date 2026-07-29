-- IF NOT EXISTS 로 둔다. 스키마 생성의 주인은 scripts/init-schemas.sql 이며(모든 서비스가
-- 자기 스키마를 필요로 하므로 DB 초기화 시 한 번에 만든다), 이 줄은 그 없이 마이그레이션만
-- 돌리는 경우를 위한 보조다. drizzle-kit 이 재생성하면 이 수정이 되돌아가므로,
-- 재생성 후에는 다시 IF NOT EXISTS 를 붙인다.
CREATE SCHEMA IF NOT EXISTS "core";
--> statement-breakpoint
CREATE TYPE "core"."follow_status" AS ENUM('PENDING', 'ACCEPTED');--> statement-breakpoint
CREATE TYPE "core"."outbox_status" AS ENUM('PENDING', 'SENT', 'FAILED');--> statement-breakpoint
CREATE TYPE "core"."post_status" AS ENUM('PENDING_MEDIA', 'PUBLISHED', 'FAILED', 'DELETED');--> statement-breakpoint
CREATE TYPE "core"."user_role" AS ENUM('USER', 'MODERATOR', 'ADMIN');--> statement-breakpoint
CREATE TYPE "core"."visibility" AS ENUM('PUBLIC', 'FOLLOWERS', 'PRIVATE');--> statement-breakpoint
CREATE TABLE "core"."comment_data" (
	"id" uuid PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"parent_id" uuid,
	"body" varchar(1000) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core"."follow_data" (
	"follower_id" uuid NOT NULL,
	"followee_id" uuid NOT NULL,
	"status" "core"."follow_status" DEFAULT 'ACCEPTED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follow_data_follower_id_followee_id_pk" PRIMARY KEY("follower_id","followee_id")
);
--> statement-breakpoint
CREATE TABLE "core"."like_data" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "like_data_post_id_user_id_pk" PRIMARY KEY("post_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "core"."outbox_data" (
	"id" uuid PRIMARY KEY NOT NULL,
	"topic" varchar(128) NOT NULL,
	"partition_key" varchar(64),
	"payload" jsonb NOT NULL,
	"status" "core"."outbox_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core"."post_data" (
	"id" uuid PRIMARY KEY NOT NULL,
	"author_id" uuid NOT NULL,
	"caption" varchar(2200),
	"location" varchar(120),
	"visibility" "core"."visibility" DEFAULT 'PUBLIC' NOT NULL,
	"status" "core"."post_status" DEFAULT 'PENDING_MEDIA' NOT NULL,
	"media_count" integer DEFAULT 0 NOT NULL,
	"ready_media_count" integer DEFAULT 0 NOT NULL,
	"like_count" integer DEFAULT 0 NOT NULL,
	"comment_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "core"."post_media_data" (
	"post_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"status" varchar(16) DEFAULT 'PENDING' NOT NULL,
	"variants" jsonb,
	CONSTRAINT "post_media_data_post_id_position_pk" PRIMARY KEY("post_id","position")
);
--> statement-breakpoint
CREATE TABLE "core"."processed_event_data" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"event_type" varchar(64) NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "core"."user_data" (
	"id" uuid PRIMARY KEY NOT NULL,
	"username" varchar(30) NOT NULL,
	"email" varchar(254) NOT NULL,
	"password_hash" text NOT NULL,
	"display_name" varchar(60) NOT NULL,
	"bio" varchar(300),
	"avatar_url" text,
	"role" "core"."user_role" DEFAULT 'USER' NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"mfa_secret" text,
	"mfa_registered" boolean DEFAULT false NOT NULL,
	"follower_count" integer DEFAULT 0 NOT NULL,
	"following_count" integer DEFAULT 0 NOT NULL,
	"post_count" integer DEFAULT 0 NOT NULL,
	"is_high_fanout" boolean DEFAULT false NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "core"."comment_data" ADD CONSTRAINT "comment_data_post_id_post_data_id_fk" FOREIGN KEY ("post_id") REFERENCES "core"."post_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."comment_data" ADD CONSTRAINT "comment_data_author_id_user_data_id_fk" FOREIGN KEY ("author_id") REFERENCES "core"."user_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."follow_data" ADD CONSTRAINT "follow_data_follower_id_user_data_id_fk" FOREIGN KEY ("follower_id") REFERENCES "core"."user_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."follow_data" ADD CONSTRAINT "follow_data_followee_id_user_data_id_fk" FOREIGN KEY ("followee_id") REFERENCES "core"."user_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."like_data" ADD CONSTRAINT "like_data_post_id_post_data_id_fk" FOREIGN KEY ("post_id") REFERENCES "core"."post_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."like_data" ADD CONSTRAINT "like_data_user_id_user_data_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."user_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."post_data" ADD CONSTRAINT "post_data_author_id_user_data_id_fk" FOREIGN KEY ("author_id") REFERENCES "core"."user_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "core"."post_media_data" ADD CONSTRAINT "post_media_data_post_id_post_data_id_fk" FOREIGN KEY ("post_id") REFERENCES "core"."post_data"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_post_created_idx" ON "core"."comment_data" USING btree ("post_id","created_at" DESC NULLS LAST) WHERE "core"."comment_data"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "comment_parent_idx" ON "core"."comment_data" USING btree ("parent_id") WHERE "core"."comment_data"."parent_id" is not null;--> statement-breakpoint
CREATE INDEX "follow_followee_idx" ON "core"."follow_data" USING btree ("followee_id","status");--> statement-breakpoint
CREATE INDEX "follow_follower_idx" ON "core"."follow_data" USING btree ("follower_id","status");--> statement-breakpoint
CREATE INDEX "like_user_idx" ON "core"."like_data" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "core"."outbox_data" USING btree ("created_at") WHERE "core"."outbox_data"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "post_author_created_idx" ON "core"."post_data" USING btree ("author_id","created_at" DESC NULLS LAST) WHERE "core"."post_data"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "post_created_idx" ON "core"."post_data" USING btree ("created_at" DESC NULLS LAST) WHERE "core"."post_data"."deleted_at" is null and "core"."post_data"."status" = 'PUBLISHED';--> statement-breakpoint
CREATE UNIQUE INDEX "post_media_media_uq" ON "core"."post_media_data" USING btree ("media_id");--> statement-breakpoint
CREATE INDEX "processed_event_at_idx" ON "core"."processed_event_data" USING btree ("processed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "user_username_lower_uq" ON "core"."user_data" USING btree (lower("username"));--> statement-breakpoint
CREATE UNIQUE INDEX "user_email_lower_uq" ON "core"."user_data" USING btree (lower("email"));