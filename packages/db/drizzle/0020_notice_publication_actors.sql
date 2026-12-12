ALTER TABLE "sys_notices" ADD COLUMN "published_by" text;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD COLUMN "revoked_by" text;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD CONSTRAINT "sys_notices_published_by_sys_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sys_notices" ADD CONSTRAINT "sys_notices_revoked_by_sys_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."sys_users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Older publish requests could succeed without changing state. Only a unique transition
-- for this Notice and publication time identifies the actor. No revocation time was stored.
WITH transitions AS (
  SELECT n.id,
         array_agg(a.user_id) FILTER (WHERE a.action = 'system:notice:publish') AS publishers,
         array_agg(a.user_id) FILTER (WHERE a.action = 'system:notice:revoke') AS revokers
  FROM sys_notices n
  JOIN sys_audit_logs a
    ON a.payload #>> '{after,id}' = n.id::text
   AND a.payload #>> '{after,publishedAt}' = to_char(n.published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  WHERE n.status IN ('published', 'revoked') AND a.status_code = 200
    AND (
      (a.action = 'system:notice:publish' AND a.payload #>> '{before,status}' IN ('draft', 'revoked')
       AND a.payload #>> '{after,status}' = 'published')
      OR
      (a.action = 'system:notice:revoke' AND n.status = 'revoked' AND a.payload #>> '{before,status}' = 'published'
       AND a.payload #>> '{after,status}' = 'revoked')
    )
  GROUP BY n.id
)
UPDATE sys_notices n
SET published_by = CASE WHEN cardinality(t.publishers) = 1 THEN t.publishers[1] END,
    revoked_by = CASE WHEN cardinality(t.revokers) = 1 THEN t.revokers[1] END
FROM transitions t
WHERE n.id = t.id;
