CREATE TYPE "core"."user_status" AS ENUM('ACTIVE', 'SUSPENDED', 'DELETED');--> statement-breakpoint
ALTER TABLE "core"."user_data" ADD COLUMN "status" "core"."user_status" DEFAULT 'ACTIVE' NOT NULL;