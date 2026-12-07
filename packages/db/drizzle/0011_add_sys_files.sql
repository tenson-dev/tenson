CREATE TABLE "sys_files" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_files_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"object_key" text NOT NULL,
	"original_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"biz_type" text DEFAULT 'general_attachment' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"dept_id" bigint NOT NULL,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_files_object_key_unique" UNIQUE("object_key")
);
--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_files" ADD CONSTRAINT "sys_files_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_files_status_expires_at_idx" ON "sys_files" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "sys_files_dept_id_idx" ON "sys_files" USING btree ("dept_id");--> statement-breakpoint
CREATE INDEX "sys_files_created_by_idx" ON "sys_files" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "sys_files_biz_type_created_at_idx" ON "sys_files" USING btree ("biz_type","created_at");