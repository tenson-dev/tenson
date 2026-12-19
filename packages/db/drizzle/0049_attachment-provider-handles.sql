CREATE TABLE "agent_attachment_provider_handles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_id" bigint NOT NULL,
	"connection_id" text NOT NULL,
	"connection_version" integer NOT NULL,
	"provider" text NOT NULL,
	"remote_id" text,
	"expires_at" timestamp with time zone,
	"status" text NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "agent_provider_handles_status_chk" CHECK ("agent_attachment_provider_handles"."status" in ('uploading','ready','pending_cleanup','unconfirmed')),
	CONSTRAINT "agent_provider_handles_ready_chk" CHECK ("agent_attachment_provider_handles"."status" <> 'ready' or ("agent_attachment_provider_handles"."remote_id" is not null and "agent_attachment_provider_handles"."expires_at" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agent_provider_handles_active_idx" ON "agent_attachment_provider_handles" USING btree ("connection_id","connection_version","file_id") WHERE "agent_attachment_provider_handles"."status" in ('uploading', 'ready');--> statement-breakpoint
CREATE INDEX "agent_provider_handles_cleanup_idx" ON "agent_attachment_provider_handles" USING btree ("next_attempt_at") WHERE "agent_attachment_provider_handles"."status" <> 'unconfirmed';--> statement-breakpoint
CREATE INDEX "agent_provider_handles_file_idx" ON "agent_attachment_provider_handles" USING btree ("file_id") WHERE "agent_attachment_provider_handles"."status" in ('uploading', 'ready');