ALTER TABLE "sys_notices" ALTER COLUMN "content" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "sys_notices" ALTER COLUMN "content" SET DATA TYPE jsonb USING (
  CASE
    WHEN "content" IS NULL OR btrim("content") = '' THEN '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb
    WHEN left(btrim("content"), 1) = '{' THEN "content"::jsonb
    ELSE jsonb_build_object(
      'type', 'doc',
      'content', jsonb_build_array(
        jsonb_build_object(
          'type', 'paragraph',
          'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', "content"))
        )
      )
    )
  END
);--> statement-breakpoint
ALTER TABLE "sys_notices" ALTER COLUMN "content" SET DEFAULT '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb;
