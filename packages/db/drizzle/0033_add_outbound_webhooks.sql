CREATE TABLE "sys_webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"subscription_id" bigint NOT NULL,
	"event_type" text NOT NULL,
	"event_id" text NOT NULL,
	"target_url" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"last_status_code" integer,
	"last_error" text,
	"response_excerpt" text,
	"duration_ms" integer,
	"next_retry_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"replayed_from_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_webhook_deliveries_status_chk" CHECK ("sys_webhook_deliveries"."status" IN ('pending', 'delivering', 'succeeded', 'failed', 'dead_letter')),
	CONSTRAINT "sys_webhook_deliveries_attempt_count_chk" CHECK ("sys_webhook_deliveries"."attempt_count" >= 0),
	CONSTRAINT "sys_webhook_deliveries_max_attempts_chk" CHECK ("sys_webhook_deliveries"."max_attempts" >= 1)
);
--> statement-breakpoint
CREATE TABLE "sys_webhook_subscriptions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"events" text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"secret_encrypted" text NOT NULL,
	"secret_prefix" text NOT NULL,
	"timeout_ms" integer DEFAULT 10000 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_webhook_subscriptions_timeout_ms_chk" CHECK ("sys_webhook_subscriptions"."timeout_ms" >= 1000 AND "sys_webhook_subscriptions"."timeout_ms" <= 30000),
	CONSTRAINT "sys_webhook_subscriptions_max_attempts_chk" CHECK ("sys_webhook_subscriptions"."max_attempts" >= 1 AND "sys_webhook_subscriptions"."max_attempts" <= 10),
	CONSTRAINT "sys_webhook_subscriptions_consecutive_failures_chk" CHECK ("sys_webhook_subscriptions"."consecutive_failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "sys_webhook_deliveries" ADD CONSTRAINT "sys_webhook_deliveries_subscription_id_sys_webhook_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."sys_webhook_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_webhook_subscriptions" ADD CONSTRAINT "sys_webhook_subscriptions_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_webhook_subscriptions" ADD CONSTRAINT "sys_webhook_subscriptions_updated_by_sys_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_webhook_deliveries_subscription_created_idx" ON "sys_webhook_deliveries" USING btree ("subscription_id","created_at");--> statement-breakpoint
CREATE INDEX "sys_webhook_deliveries_status_created_idx" ON "sys_webhook_deliveries" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "sys_webhook_deliveries_event_type_idx" ON "sys_webhook_deliveries" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "sys_webhook_subscriptions_enabled_idx" ON "sys_webhook_subscriptions" USING btree ("enabled");--> statement-breakpoint
CREATE OR REPLACE TRIGGER "trg_sys_webhook_subscriptions_set_updated_at" BEFORE UPDATE ON "sys_webhook_subscriptions" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "trg_sys_webhook_deliveries_set_updated_at" BEFORE UPDATE ON "sys_webhook_deliveries" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
INSERT INTO "sys_export_biz_types" ("code") VALUES ('audit_logs'), ('login_logs') ON CONFLICT ("code") DO NOTHING;
