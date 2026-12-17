ALTER TABLE "sys_audit_logs" ADD COLUMN "actor_type" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD COLUMN "interrupt_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "sys_audit_logs_interrupt_id_idx" ON "sys_audit_logs" USING btree ("interrupt_id") WHERE "sys_audit_logs"."interrupt_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD CONSTRAINT "sys_audit_logs_actor_type_check" CHECK ("sys_audit_logs"."actor_type" IN ('user', 'agent'));