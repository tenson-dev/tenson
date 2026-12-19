CREATE TABLE "agent_attachment_derivatives" (
	"file_id" bigint NOT NULL,
	"purpose" text NOT NULL,
	"version" integer NOT NULL,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"object_key" text,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'generating' NOT NULL,
	"write_until" timestamp with time zone,
	"generated_at" timestamp with time zone,
	CONSTRAINT "agent_attachment_derivatives_pk" PRIMARY KEY("file_id","purpose","version"),
	CONSTRAINT "agent_attachment_derivatives_generation_unique" UNIQUE("generation"),
	CONSTRAINT "agent_attachment_derivatives_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "agent_attachment_derivatives_purpose_chk" CHECK ("agent_attachment_derivatives"."purpose" in ('thumbnail','model')),
	CONSTRAINT "agent_attachment_derivatives_status_chk" CHECK ("agent_attachment_derivatives"."status" in ('generating','writing','ready','pending_cleanup')),
	CONSTRAINT "agent_attachment_derivatives_reservation_chk" CHECK (("agent_attachment_derivatives"."object_key" is null and "agent_attachment_derivatives"."size_bytes"=0 and "agent_attachment_derivatives"."status" in ('generating','pending_cleanup')) or ("agent_attachment_derivatives"."object_key" is not null and "agent_attachment_derivatives"."size_bytes">0 and "agent_attachment_derivatives"."status"<>'generating')),
	CONSTRAINT "agent_attachment_derivatives_deadline_chk" CHECK ("agent_attachment_derivatives"."status" not in ('generating','writing') or "agent_attachment_derivatives"."write_until" is not null)
);
--> statement-breakpoint
CREATE TABLE "agent_attachment_probes" (
	"file_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason_code" text,
	"facts" jsonb,
	"requester" jsonb,
	"attempt" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_attachment_probes_pk" PRIMARY KEY("file_id","version"),
	CONSTRAINT "agent_attachment_probes_status_chk" CHECK ("agent_attachment_probes"."status" in ('pending','running','passed','rejected','failed')),
	CONSTRAINT "agent_attachment_probes_facts_chk" CHECK (("agent_attachment_probes"."status" = 'passed') = ("agent_attachment_probes"."facts" is not null))
);
--> statement-breakpoint
ALTER TABLE "agent_attachment_derivatives" ADD CONSTRAINT "agent_attachment_derivatives_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_attachment_probes" ADD CONSTRAINT "agent_attachment_probes_file_id_sys_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."sys_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_attachment_derivatives_cleanup_idx" ON "agent_attachment_derivatives" USING btree ("status","write_until");--> statement-breakpoint
CREATE INDEX "agent_attachment_probes_queue_idx" ON "agent_attachment_probes" USING btree ("version","file_id") WHERE "agent_attachment_probes"."status" in ('pending','running');