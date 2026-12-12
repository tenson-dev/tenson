CREATE TABLE "example_attachment_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "example_attachment_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"record_no" text NOT NULL,
	"dept_id" bigint NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "example_attachment_records_record_no_unique" UNIQUE("record_no")
);
--> statement-breakpoint
CREATE TABLE "sys_attachments" (
	"file_id" bigint NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"field" text NOT NULL,
	"sort_order" integer NOT NULL,
	"linked_by" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_attachments_pk" PRIMARY KEY("entity_type","entity_id","field","file_id")
);
--> statement-breakpoint
ALTER TABLE "example_attachment_records" ADD CONSTRAINT "example_attachment_records_dept_id_sys_departments_id_fk" FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "example_attachment_records" ADD CONSTRAINT "example_attachment_records_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_attachments" ADD CONSTRAINT "sys_attachments_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_attachments" ADD CONSTRAINT "sys_attachments_linked_by_sys_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."sys_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_attachments_file_id_idx" ON "sys_attachments" USING btree ("file_id");