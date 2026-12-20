CREATE TABLE "agent_definitions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"system_prompt" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"model_id" text,
	"api" text,
	"reasoning_effort" text,
	"fallback_model_ids" text[] DEFAULT '{}' NOT NULL,
	"attempt_timeout_ms" integer,
	"tools" text[] NOT NULL,
	"department_audit_skill" boolean DEFAULT false NOT NULL,
	"allowed_role_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "agent_definitions_slug_unique" UNIQUE("slug"),
	CONSTRAINT "agent_definitions_builtin" CHECK ("agent_definitions"."is_builtin" = ("agent_definitions"."slug" = 'copilot') AND (NOT "agent_definitions"."is_builtin" OR ("agent_definitions"."deleted_at" IS NULL AND "agent_definitions"."status" = 'active' AND cardinality("agent_definitions"."allowed_role_ids") = 0))),
	CONSTRAINT "agent_definitions_model" CHECK (("agent_definitions"."model_id" IS NULL AND "agent_definitions"."api" IS NULL AND "agent_definitions"."reasoning_effort" IS NULL AND cardinality("agent_definitions"."fallback_model_ids") = 0 AND "agent_definitions"."attempt_timeout_ms" IS NULL) OR ("agent_definitions"."model_id" IS NOT NULL AND "agent_definitions"."api" IS NOT NULL AND "agent_definitions"."api" IN ('responses', 'chat-completions', 'anthropic', 'gemini') AND NOT ("agent_definitions"."model_id" = ANY("agent_definitions"."fallback_model_ids")) AND ("agent_definitions"."attempt_timeout_ms" IS NULL OR "agent_definitions"."attempt_timeout_ms" > 0)))
);
--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_model_id_agent_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."agent_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_definitions" ADD CONSTRAINT "agent_definitions_created_by_sys_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_definitions_model_idx" ON "agent_definitions" USING btree ("model_id");
--> statement-breakpoint
INSERT INTO "agent_definitions" ("slug", "name", "status", "is_builtin", "department_audit_skill", "tools")
VALUES ('copilot', 'Copilot', 'active', true, true, ARRAY['countMyConversations', 'openUsers', 'requestUserStatus', 'updateUserStatus', 'listScheduledJobs', 'listFailedJobLogs', 'listNotices', 'getNoticeDetail', 'triggerScheduledJobRun', 'createNoticeDraft', 'updateNoticeDraft', 'countBannedUsers', 'exportBannedUsers', 'getDepartmentTree', 'listRoles', 'getRole', 'compareRoles', 'searchAuditLogs', 'searchLoginLogs', 'getSystemSettings', 'listAttachments', 'readAttachment', 'reviewDepartmentAudit']);