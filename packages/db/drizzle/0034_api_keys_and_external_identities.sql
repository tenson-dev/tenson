CREATE TABLE "sys_api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"permissions" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_used_ip" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "sys_api_keys_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "sys_user_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sys_users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_audit_logs" ADD COLUMN "api_key_id" text;--> statement-breakpoint
ALTER TABLE "sys_sessions" ADD COLUMN "reauthenticated_identity_id" text;--> statement-breakpoint
ALTER TABLE "sys_sessions" ADD COLUMN "reauthenticated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sys_users" ADD COLUMN "service_account" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sys_api_keys" ADD CONSTRAINT "sys_api_keys_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_user_identities" ADD CONSTRAINT "sys_user_identities_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_api_keys_user_id_idx" ON "sys_api_keys" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sys_user_identities_provider_subject_uidx" ON "sys_user_identities" USING btree ("provider","issuer","subject");--> statement-breakpoint
CREATE UNIQUE INDEX "sys_user_identities_user_provider_uidx" ON "sys_user_identities" USING btree ("user_id","provider","issuer");--> statement-breakpoint
ALTER TABLE "sys_sessions" ADD CONSTRAINT "sys_sessions_reauthenticated_identity_id_sys_user_identities_id_fk" FOREIGN KEY ("reauthenticated_identity_id") REFERENCES "public"."sys_user_identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_sessions_reauthenticated_identity_idx" ON "sys_sessions" USING btree ("reauthenticated_identity_id");--> statement-breakpoint
ALTER TABLE "sys_users" ADD CONSTRAINT "sys_users_service_account_no_password_chk" CHECK (NOT "sys_users"."service_account" OR "sys_users"."password_hash" IS NULL);