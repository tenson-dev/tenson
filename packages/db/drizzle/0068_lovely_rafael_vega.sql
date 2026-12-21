ALTER TABLE "agent_interrupts" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_interrupts" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "agent_interrupts_expiry_idx" ON "agent_interrupts" USING btree ("expires_at") WHERE "agent_interrupts"."status" = 'pending';
--> statement-breakpoint
UPDATE "agent_interrupts" SET "expires_at" = to_timestamp("requested_at" / 1000.0) + interval '24 hours' WHERE "kind" = 'tool-approval' AND "status" = 'pending';
