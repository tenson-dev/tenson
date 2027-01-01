CREATE TABLE "sys_notification_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"notification_id" text,
	"event_type" text NOT NULL,
	"topic_key" text NOT NULL,
	"channel" text NOT NULL,
	"recipient_user_id" text,
	"destination_masked" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"provider" text,
	"provider_message_id" text,
	"error_summary" text,
	"cancellation_key" text,
	"dedupe_key" text,
	"payload_encrypted" text,
	"replayed_from_id" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_notification_deliveries_status_chk" CHECK ("sys_notification_deliveries"."status" IN ('pending','deferred','delivering','delivered','failed','dead_letter','cancelled','skipped_preference','skipped_quiet_hours','skipped_degraded','skipped_no_destination'))
);
--> statement-breakpoint
CREATE TABLE "sys_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"topic_key" text NOT NULL,
	"event_type" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"action_url" text,
	"dedupe_key" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_notifications_severity_chk" CHECK ("sys_notifications"."severity" IN ('info', 'warning', 'error', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "sys_user_notification_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"channel_overrides" jsonb NOT NULL,
	"topic_overrides" jsonb NOT NULL,
	"quiet_hours_enabled" boolean NOT NULL,
	"quiet_hours_start" text NOT NULL,
	"quiet_hours_end" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sys_notification_deliveries" ADD CONSTRAINT "sys_notification_deliveries_notification_id_sys_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."sys_notifications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_notification_deliveries" ADD CONSTRAINT "sys_notification_deliveries_recipient_user_id_sys_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_notification_deliveries" ADD CONSTRAINT "sys_notification_deliveries_replayed_from_id_sys_notification_deliveries_id_fk" FOREIGN KEY ("replayed_from_id") REFERENCES "public"."sys_notification_deliveries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_notifications" ADD CONSTRAINT "sys_notifications_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_user_notification_preferences" ADD CONSTRAINT "sys_user_notification_preferences_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_notification_deliveries_cancellation_idx" ON "sys_notification_deliveries" USING btree ("cancellation_key","status");--> statement-breakpoint
CREATE INDEX "sys_notification_deliveries_status_created_idx" ON "sys_notification_deliveries" USING btree ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sys_notification_deliveries_recipient_created_idx" ON "sys_notification_deliveries" USING btree ("recipient_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sys_notification_deliveries_notification_idx" ON "sys_notification_deliveries" USING btree ("notification_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sys_notification_deliveries_active_replay_uidx" ON "sys_notification_deliveries" USING btree ("replayed_from_id") WHERE "sys_notification_deliveries"."replayed_from_id" IS NOT NULL AND "sys_notification_deliveries"."status" IN ('pending','deferred','delivering','failed','delivered');--> statement-breakpoint
CREATE INDEX "sys_notifications_user_read_created_idx" ON "sys_notifications" USING btree ("user_id","read_at","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sys_notifications_user_topic_created_idx" ON "sys_notifications" USING btree ("user_id","topic_key","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sys_notifications_created_idx" ON "sys_notifications" USING btree ("created_at");--> statement-breakpoint
-- 先排空旧发布和已读事务，避免回填与删行之间遗漏新接收人或回执。
LOCK TABLE sys_notices, sys_notice_reads IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
WITH targeted AS (
  SELECT n.*,
    CASE
      WHEN action_url ~ '^/system/webhooks([?#]|$)' THEN 'ops.webhook_health'
      WHEN action_url ~ '^/agent/automations([?#]|$)' THEN 'agent.automation'
      ELSE 'legacy.notice'
    END AS topic_key
  FROM sys_notices AS n
  WHERE recipient_user_ids IS NOT NULL
)
INSERT INTO sys_notifications
  (id, user_id, topic_key, event_type, severity, title, body, action_url, read_at, created_at)
SELECT gen_random_uuid()::text, recipient.user_id, n.topic_key,
  -- 旧自动化简报、失败与暂停共用动作路径，不能从链接反推具体事件。
  'notice.migrated', CASE WHEN n.topic_key = 'ops.webhook_health' THEN 'warning' ELSE 'info' END,
  n.title,
  -- 旧写入每行生成一个段落，空行没有 content，仍需保留换行。
  array_to_string(ARRAY(
    SELECT paragraph #>> '{content,0,text}'
    FROM jsonb_array_elements(n.content -> 'content') WITH ORDINALITY AS lines(paragraph, position)
    ORDER BY position
  ), E'\n', ''),
  n.action_url, r.read_at, COALESCE(n.published_at, n.created_at)
FROM targeted AS n
CROSS JOIN LATERAL (SELECT DISTINCT unnest(n.recipient_user_ids) AS user_id) AS recipient
INNER JOIN sys_users AS u ON u.id = recipient.user_id
LEFT JOIN sys_notice_reads AS r
  ON r.notice_id = n.id AND r.publication_number = n.publication_number AND r.user_id = recipient.user_id;
--> statement-breakpoint
DELETE FROM sys_notices WHERE recipient_user_ids IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "sys_notices" DROP COLUMN "action_url";--> statement-breakpoint
ALTER TABLE "sys_notices" DROP COLUMN "recipient_user_ids";
