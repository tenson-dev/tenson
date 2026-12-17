CREATE TABLE "usage_daily_rollups" (
	"day" date NOT NULL,
	"user_id" text NOT NULL,
	"dept_id" bigint,
	"metric_code" text NOT NULL,
	"quantity" bigint NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	CONSTRAINT "usage_daily_rollups_metric_code_day_dept_id_user_id_unique" UNIQUE NULLS NOT DISTINCT("metric_code","day","dept_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"idempotency_key" text NOT NULL,
	"user_id" text NOT NULL,
	"dept_id" bigint,
	"metric_code" text NOT NULL,
	"quantity" bigint NOT NULL,
	"cost_micro_usd" bigint NOT NULL,
	"api_key_id" text,
	"app_id" text,
	"agent_id" text,
	"trace_id" text,
	"metadata" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"rolled_up_at" timestamp with time zone,
	CONSTRAINT "usage_events_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "usage_quotas" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" text NOT NULL,
	"dept_id" bigint,
	"user_id" text,
	"metric_code" text NOT NULL,
	"period" text NOT NULL,
	"quota_limit" bigint NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "usage_quotas_metric_code_scope_type_scope_id_period_unique" UNIQUE("metric_code","scope_type","scope_id","period"),
	CONSTRAINT "usage_quota_limit" CHECK ("usage_quotas"."quota_limit" BETWEEN 1 AND 9007199254740991 AND "usage_quotas"."period" IN ('minute','day','month','monthCost')),
	CONSTRAINT "usage_quota_target" CHECK (CASE "usage_quotas"."scope_type"
    WHEN 'dept' THEN "usage_quotas"."dept_id" IS NOT NULL AND "usage_quotas"."scope_id" = "usage_quotas"."dept_id"::text AND "usage_quotas"."user_id" IS NULL
    WHEN 'user' THEN "usage_quotas"."user_id" IS NOT NULL AND "usage_quotas"."scope_id" = "usage_quotas"."user_id" AND "usage_quotas"."dept_id" IS NULL
    WHEN 'global' THEN "usage_quotas"."scope_id" = '*' AND "usage_quotas"."user_id" IS NULL AND "usage_quotas"."dept_id" IS NULL
    WHEN 'agent' THEN "usage_quotas"."scope_id" <> '' AND "usage_quotas"."user_id" IS NULL AND "usage_quotas"."dept_id" IS NULL
    ELSE false END)
);
--> statement-breakpoint
ALTER TABLE "usage_daily_rollups" ADD CONSTRAINT "usage_daily_rollups_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily_rollups" ADD CONSTRAINT "usage_daily_rollups_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_quotas" ADD CONSTRAINT "usage_quotas_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_quotas" ADD CONSTRAINT "usage_quotas_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_quotas" ADD CONSTRAINT "usage_quotas_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_events_pending_idx" ON "usage_events" USING btree ("id") WHERE "usage_events"."rolled_up_at" IS NULL;