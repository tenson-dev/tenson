CREATE TABLE "sys_mfa_challenges" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"purpose" text NOT NULL,
	"token_hash" text NOT NULL,
	"webauthn_challenge" text,
	"ip_address" text,
	"user_agent" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_mfa_challenges_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "sys_mfa_challenges_purpose_chk" CHECK ("sys_mfa_challenges"."purpose" IN ('login', 'webauthn_register'))
);
--> statement-breakpoint
CREATE TABLE "sys_mfa_recovery_codes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sys_mfa_totp" (
	"user_id" text PRIMARY KEY NOT NULL,
	"secret_encrypted" text NOT NULL,
	"verified_at" timestamp with time zone,
	"last_used_counter" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sys_mfa_webauthn_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"counter" bigint DEFAULT 0 NOT NULL,
	"transports" text[],
	"device_type" text DEFAULT 'singleDevice' NOT NULL,
	"backed_up" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sys_mfa_webauthn_credentials_credential_id_unique" UNIQUE("credential_id"),
	CONSTRAINT "sys_mfa_webauthn_credentials_device_type_chk" CHECK ("sys_mfa_webauthn_credentials"."device_type" IN ('singleDevice', 'multiDevice')),
	CONSTRAINT "sys_mfa_webauthn_credentials_counter_chk" CHECK ("sys_mfa_webauthn_credentials"."counter" >= 0)
);
--> statement-breakpoint
ALTER TABLE "sys_mfa_challenges" ADD CONSTRAINT "sys_mfa_challenges_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_mfa_recovery_codes" ADD CONSTRAINT "sys_mfa_recovery_codes_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_mfa_totp" ADD CONSTRAINT "sys_mfa_totp_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_mfa_webauthn_credentials" ADD CONSTRAINT "sys_mfa_webauthn_credentials_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_mfa_challenges_user_id_idx" ON "sys_mfa_challenges" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sys_mfa_challenges_expires_at_idx" ON "sys_mfa_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sys_mfa_recovery_codes_user_code_uidx" ON "sys_mfa_recovery_codes" USING btree ("user_id","code_hash");--> statement-breakpoint
CREATE INDEX "sys_mfa_recovery_codes_user_unused_idx" ON "sys_mfa_recovery_codes" USING btree ("user_id") WHERE "sys_mfa_recovery_codes"."used_at" IS NULL;--> statement-breakpoint
CREATE INDEX "sys_mfa_webauthn_credentials_user_id_idx" ON "sys_mfa_webauthn_credentials" USING btree ("user_id");--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_mfa_totp_set_updated_at_trg" BEFORE UPDATE ON "sys_mfa_totp" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();--> statement-breakpoint
CREATE OR REPLACE TRIGGER "sys_mfa_webauthn_credentials_set_updated_at_trg" BEFORE UPDATE ON "sys_mfa_webauthn_credentials" FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();