CREATE TABLE "sys_login_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sys_login_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"username" text NOT NULL,
	"user_id" text,
	"status" text NOT NULL,
	"fail_reason" text,
	"ip" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sys_login_logs" ADD CONSTRAINT "sys_login_logs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sys_login_logs_created_at_idx" ON "sys_login_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "sys_login_logs_username_idx" ON "sys_login_logs" USING btree ("username");--> statement-breakpoint
CREATE INDEX "sys_login_logs_user_id_idx" ON "sys_login_logs" USING btree ("user_id");