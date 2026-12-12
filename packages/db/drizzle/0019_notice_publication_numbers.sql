ALTER TABLE "sys_notices" ADD COLUMN "publication_number" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Only published Notices have a known active publication. Legacy draft receipts stay at 0,
-- outside the positive publication numbers assigned when those drafts are published.
UPDATE "sys_notices" SET "publication_number" = 1 WHERE "status" = 'published';
--> statement-breakpoint
ALTER TABLE "sys_notice_reads" ADD COLUMN "publication_number" integer;
--> statement-breakpoint
UPDATE "sys_notice_reads" AS receipt
SET "publication_number" = notice."publication_number"
FROM "sys_notices" AS notice
WHERE receipt."notice_id" = notice."id";
--> statement-breakpoint
ALTER TABLE "sys_notice_reads" ALTER COLUMN "publication_number" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "sys_notice_reads" DROP CONSTRAINT "sys_notice_reads_notice_id_user_id_pk";
--> statement-breakpoint
ALTER TABLE "sys_notice_reads" ADD CONSTRAINT "sys_notice_reads_notice_id_publication_number_user_id_pk" PRIMARY KEY("notice_id","publication_number","user_id");
