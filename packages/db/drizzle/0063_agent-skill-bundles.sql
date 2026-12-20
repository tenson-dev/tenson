TRUNCATE TABLE "agent_skills" CASCADE;
--> statement-breakpoint
CREATE TABLE "agent_skill_files" (
	"skill_id" bigint NOT NULL,
	"path" text NOT NULL,
	"kind" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"is_text" boolean NOT NULL,
	"sha256" text NOT NULL,
	"content" "bytea" NOT NULL,
	CONSTRAINT "agent_skill_files_skill_id_path_pk" PRIMARY KEY("skill_id","path")
);
--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "version" text;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "license" text;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "compatibility" text;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "source_kind" text NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "bundle_sha256" text NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "has_scripts" boolean NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "file_count" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_skills" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_skill_files" ADD CONSTRAINT "agent_skill_files_skill_id_agent_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."agent_skills"("id") ON DELETE cascade ON UPDATE no action;