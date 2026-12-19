CREATE TABLE "agent_attachment_drafts" (
	"file_id" bigint PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"api_key_id" text
);
--> statement-breakpoint
ALTER TABLE "sys_files" DROP CONSTRAINT "sys_files_biz_type_chk";--> statement-breakpoint
ALTER TABLE "agent_attachment_drafts" ADD CONSTRAINT "agent_attachment_drafts_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_biz_type_chk" CHECK ("sys_files"."biz_type" IN ('general_attachment', 'agent_attachment', 'standalone', 'user_avatar', 'export_artifact', 'import_error_report', 'import_source'));