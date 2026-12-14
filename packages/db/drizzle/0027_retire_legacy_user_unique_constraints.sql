-- Verify all three replacement unique indexes exist with exact table, uniqueness, key expression,
-- and partial predicate BEFORE retiring legacy exact-case unique constraints.
DO $$
DECLARE
  expected RECORD;
  actual RECORD;
BEGIN
  FOR expected IN
    SELECT *
    FROM (
      VALUES
        (
          'sys_users_active_username_uidx',
          'sys_users',
          'USING btree (lower(username)) WHERE (deleted_at IS NULL)',
          '(deleted_at IS NULL)'
        ),
        (
          'sys_users_active_email_uidx',
          'sys_users',
          'USING btree (lower(email)) WHERE (deleted_at IS NULL)',
          '(deleted_at IS NULL)'
        ),
        (
          'sys_departments_path_uidx',
          'sys_departments',
          'USING btree (path)',
          NULL
        )
    ) AS req(index_name, table_name, expected_clause, expected_predicate)
  LOOP
    SELECT
      t.relname AS table_name,
      i.indisunique AS is_unique,
      i.indisvalid AS is_valid,
      i.indisready AS is_ready,
      pg_get_indexdef(i.indexrelid) AS index_def,
      pg_get_expr(i.indpred, i.indrelid) AS predicate
    INTO actual
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = expected.index_name
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Required unique index "%" is missing; refusing to drop legacy constraints', expected.index_name;
    END IF;

    IF actual.table_name IS DISTINCT FROM expected.table_name
       OR NOT actual.is_unique
       OR NOT actual.is_valid
       OR NOT actual.is_ready
       OR actual.predicate IS DISTINCT FROM expected.expected_predicate
       OR right(actual.index_def, char_length(expected.expected_clause)) IS DISTINCT FROM expected.expected_clause
    THEN
      RAISE EXCEPTION 'Required unique index "%" definition mismatch (table=%, unique=%, valid=%, ready=%, predicate=%, def=%); refusing to drop legacy constraints',
        expected.index_name,
        actual.table_name,
        actual.is_unique,
        actual.is_valid,
        actual.is_ready,
        COALESCE(actual.predicate, '<none>'),
        actual.index_def;
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_email_unique";--> statement-breakpoint
ALTER TABLE "sys_users" DROP CONSTRAINT IF EXISTS "sys_users_username_unique";
