ALTER TABLE "agent_model_connections" ADD COLUMN "access_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "submitted_message_id" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "request_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_runs_submission_idx" ON "agent_runs" USING btree ("thread_id","submitted_message_id") WHERE "agent_runs"."submitted_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_runs_running_idx" ON "agent_runs" USING btree ("started_at") WHERE "agent_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "sys_attachments_agent_thread_idx" ON "sys_attachments" USING btree (split_part("entity_id", ':', 1)) WHERE "sys_attachments"."entity_type" = 'agent_message';--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_submission_pair" CHECK (("agent_runs"."submitted_message_id" IS NULL) = ("agent_runs"."request_fingerprint" IS NULL));