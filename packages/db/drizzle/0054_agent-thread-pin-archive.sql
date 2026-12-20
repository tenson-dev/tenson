ALTER TABLE "agent_threads" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "agent_threads_owner_pin_idx" ON "agent_threads" USING btree ("user_id","agent_id","api_key_id","archived_at","pinned_at" DESC NULLS LAST,"updated_at" DESC NULLS LAST);