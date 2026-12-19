ALTER TABLE "agent_attachment_derivatives" ADD COLUMN "page_number" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_attachment_derivatives" DROP CONSTRAINT "agent_attachment_derivatives_pk";
--> statement-breakpoint
ALTER TABLE "agent_attachment_derivatives" ADD CONSTRAINT "agent_attachment_derivatives_pk" PRIMARY KEY("file_id","purpose","version","page_number");--> statement-breakpoint
ALTER TABLE "agent_attachment_derivatives" ADD CONSTRAINT "agent_attachment_derivatives_page_chk" CHECK ("agent_attachment_derivatives"."page_number"=0 or ("agent_attachment_derivatives"."purpose"='model' and "agent_attachment_derivatives"."page_number">0));