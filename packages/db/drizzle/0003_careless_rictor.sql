CREATE TABLE "sys_storage_inspections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"triggered_by" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"summary" jsonb,
	"truncated" boolean DEFAULT false NOT NULL,
	"pending_cleanup" integer,
	"quarantined" integer,
	"orphan_sample" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_storage_inspections_status_chk" CHECK ("sys_storage_inspections"."status" in ('pending','running','completed','failed')),
	CONSTRAINT "sys_storage_inspections_sample_chk" CHECK (jsonb_array_length("sys_storage_inspections"."orphan_sample") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "sys_storage_inspections" ADD CONSTRAINT "sys_storage_inspections_triggered_by_sys_users_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_storage_inspections_created_idx" ON "sys_storage_inspections" USING btree ("created_at","id");