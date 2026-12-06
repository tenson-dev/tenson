CREATE TABLE "sys_audit_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_audit_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text,
	"impersonated_by" text,
	"session_id" text,
	"action" text NOT NULL,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"status_code" integer NOT NULL,
	"payload" jsonb,
	"ip" "inet",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "phone_encrypted" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "phone_hash" text;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD CONSTRAINT "sys_audit_logs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD CONSTRAINT "sys_audit_logs_impersonated_by_user_id_fk" FOREIGN KEY ("impersonated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_audit_logs_created_at_idx" ON "sys_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sys_audit_logs_user_id_idx" ON "sys_audit_logs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sys_audit_logs_action_idx" ON "sys_audit_logs" USING btree ("action");--> statement-breakpoint
CREATE INDEX "sys_audit_logs_impersonated_by_idx" ON "sys_audit_logs" USING btree ("impersonated_by") WHERE "sys_audit_logs"."impersonated_by" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "user_phone_hash_idx" ON "user" USING btree ("phone_hash") WHERE "user"."phone_hash" IS NOT NULL;