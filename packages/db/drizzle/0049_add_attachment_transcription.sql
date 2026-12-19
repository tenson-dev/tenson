CREATE TABLE "agent_attachment_transcription_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_id" bigint NOT NULL,
	"model_id" text NOT NULL,
	"model_name" text NOT NULL,
	"connection_id" text NOT NULL,
	"connection_version" integer NOT NULL,
	"rules_version" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"waiters" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_attachment_transcription_tasks_state_chk" CHECK ("agent_attachment_transcription_tasks"."status" in ('queued','running','failed') and ("agent_attachment_transcription_tasks"."status"='failed')=("agent_attachment_transcription_tasks"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_transcripts" (
	"file_id" bigint NOT NULL,
	"model_id" text NOT NULL,
	"model_name" text NOT NULL,
	"connection_id" text NOT NULL,
	"connection_version" integer NOT NULL,
	"rules_version" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"text_encrypted" text NOT NULL,
	"expires_at" timestamp with time zone DEFAULT clock_timestamp() + interval '24 hours' NOT NULL,
	CONSTRAINT "agent_attachment_transcripts_pk" PRIMARY KEY("file_id","model_id","model_name","connection_id","connection_version","rules_version","start_ms","end_ms"),
	CONSTRAINT "agent_attachment_transcripts_range_chk" CHECK ("agent_attachment_transcripts"."start_ms" >= 0 and "agent_attachment_transcripts"."end_ms" > "agent_attachment_transcripts"."start_ms" and "agent_attachment_transcripts"."end_ms" - "agent_attachment_transcripts"."start_ms" <= 60000)
);
--> statement-breakpoint
ALTER TABLE "agent_attachment_transcription_tasks" ADD CONSTRAINT "agent_attachment_transcription_tasks_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_attachment_transcripts" ADD CONSTRAINT "agent_attachment_transcripts_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_attachment_transcription_active_idx" ON "agent_attachment_transcription_tasks" USING btree ("file_id","model_id","model_name","connection_id","connection_version","rules_version") WHERE "agent_attachment_transcription_tasks"."status"<>'failed';--> statement-breakpoint
CREATE INDEX "agent_attachment_transcription_tasks_updated_idx" ON "agent_attachment_transcription_tasks" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "agent_attachment_transcripts_expiry_idx" ON "agent_attachment_transcripts" USING btree ("expires_at");