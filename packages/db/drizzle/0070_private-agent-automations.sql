ALTER TABLE "agent_automations" RENAME COLUMN "created_by" TO "user_id";--> statement-breakpoint
ALTER TABLE "agent_automations" DROP CONSTRAINT "agent_automations_dept_name_unique";--> statement-breakpoint
ALTER TABLE "agent_automations" DROP CONSTRAINT "agent_automations_department_id_sys_departments_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_automations" DROP CONSTRAINT "agent_automations_created_by_sys_users_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_automations" DROP CONSTRAINT "agent_automations_service_account_id_sys_users_id_fk";
--> statement-breakpoint
-- 0069 allowed a deleted creator. Never transfer ownerless rules to another User.
ALTER TABLE "agent_automations" ALTER COLUMN "user_id" SET NOT NULL;
--> statement-breakpoint
UPDATE "agent_automations"
SET "delivery" = "delivery" - 'webhook' #- '{notice,recipientUserIds}' #- '{email,recipientUserIds}';
--> statement-breakpoint
DROP INDEX "agent_automations_dept_status_idx";--> statement-breakpoint
DROP INDEX "agent_automations_account_idx";--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_user_id_sys_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."sys_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_automations_user_status_idx" ON "agent_automations" USING btree ("user_id","status");--> statement-breakpoint
ALTER TABLE "agent_automations" DROP COLUMN "department_id";--> statement-breakpoint
ALTER TABLE "agent_automations" DROP COLUMN "service_account_id";--> statement-breakpoint
ALTER TABLE "agent_automations" ADD CONSTRAINT "agent_automations_user_name_unique" UNIQUE("user_id","name");