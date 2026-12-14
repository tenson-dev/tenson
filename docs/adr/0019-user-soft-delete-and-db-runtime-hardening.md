# ADR-0019: User Soft-Delete Archival and Database Runtime Hardening

## Status

Accepted

## Context

`sys_users` previously used hard deletion (`DELETE FROM sys_users`) with exact-case table-level `UNIQUE` constraints on `username` and `email`. In production, departing **Users** commonly own historical **Files**, **Export Jobs**, **Attachment References**, **Notice** read receipts, **Audit Logs**, and **Login Logs** backed by `ON DELETE RESTRICT` or audit foreign keys, causing hard deletes to fail or break historical traceability.

At the same time, standalone database connections and migrations needed production resilience guarantees: idle client disconnect protection (`pool.on("error")`), configurable pool/timeout/TLS settings, bounded migration lock waits, non-blocking `CREATE INDEX CONCURRENTLY` retries that recover from `INVALID` index remnants, and single-table/non-cross-table DDL isolation.

## Decision

1. **User Soft-Delete Archival (`sys_users.deleted_at`)**
   - Deleting a **User** sets `deleted_at = NOW()`, immediately revokes all active **Sessions** and password reset tokens, removes active **Role** bindings, and keeps the **User** row intact so all historical foreign keys remain valid and traceable.
   - Case-insensitive uniqueness is enforced on active **Users** only (`deleted_at IS NULL`) via partial unique indexes `sys_users_active_username_uidx` (`lower(username)`) and `sys_users_active_email_uidx` (`lower(email)`), allowing future **Users** to reuse archived usernames and emails.
   - Archived **Users** are excluded from sign-in, password recovery, **Session** validation, **Authorization Snapshot** loading, **Impersonation**, profile/preference updates, active user listings, exports, imports, and seeding.
   - Historical views (**Audit Log**, **Login Log**, **File** list/detail/picker candidates, **Notice** list/detail/inbox/readers, **System Config** / **System Settings**, and **Scheduled Job** lists) expose boolean archived indicators (`userArchived`, `impersonatedByArchived`, `uploaderArchived`, `createdByArchived`, `publishedByArchived`, `revokedByArchived`, `updatedByArchived`) and render a secondary archived badge (without linking archived usernames to `/system/users?keyword=...`) so operators can distinguish an archived **User** from a recreated **User** sharing the same name or username.
   - Deleting a **Department** locks the target **Department** row `FOR UPDATE` inside the transaction before pre-checking active **Users**, archived **Users**, **Files**, and business attachment records (and maps `23503` FK violations as defense-in-depth), returning semantic `409 Conflict` errors deterministically even under concurrent inserts (`errors.departmentHasUsers`, `errors.departmentHasArchivedUsers`, `errors.departmentHasFiles`, `errors.departmentHasRecords`).

2. **Database Pool, Migration, and `ltree` Hardening**
   - `createDbPool` always attaches an `error` listener (defaulting to structured stderr JSON) so idle client terminations (RDS failover, PgBouncer reset, `pg_terminate_backend`) never crash Node.js processes, and supports configurable pool bounds, statement/lock/idle-in-transaction timeouts, TLS (`DB_SSL_MODE`, `DB_SSL_CA`, `DB_SSL_REJECT_UNAUTHORIZED`), slow-SQL truncation, read-only health probes, and transient `40001`/`40P01` retries (`withDatabaseRetry`).
   - Standalone migrations (`packages/db/src/migrate.ts`) acquire the session advisory lock using non-blocking `pg_try_advisory_lock` polling bounded by `lock_timeout` so waiting migrators do not hold a backend snapshot that deadlocks (`40P01`) against `CREATE INDEX CONCURRENTLY`.
   - Before executing any `CREATE [UNIQUE] INDEX CONCURRENTLY`, the migrator inspects `pg_index` and drops any leftover `INVALID` index of the same name (`indisvalid = false`), refuses to skip or overwrite any existing valid index whose table, uniqueness, key expression, or `WHERE` predicate disagrees with the migration definition, and verifies exact index definition + `indisvalid = true AND indisready = true` afterward. Migration `0027` re-verifies all three replacement unique indexes in PostgreSQL before dropping legacy `sys_users_{username,email}_unique` constraints.
   - `sys_export_biz_types` serves as the database-level registry for **Export Job** `biz_type` values (`sys_export_jobs.biz_type REFERENCES sys_export_biz_types(code)`), seeded with built-in `EXPORT_BIZ_TYPE_VALUES` (`users`) while allowing ADR-0013 business modules to register additional export types without altering the core schema.
   - Heavy column rewrites (`sys_login_logs.ip`, `sys_sessions.ip_address`) run in isolated single-table migrations, and table `CHECK`/FK constraints use `NOT VALID` followed by non-blocking `VALIDATE CONSTRAINT` per statement so locks are never held across unrelated tables.
   - `isValidLtreePath` enforces PostgreSQL 17 `ltree` label (`<= 1000` chars) and path (`<= 65535`) bounds; malformed or missing (`undefined`) `deptPath` values in cached **Authorization Snapshots** or **Data Scope** filters fail closed (`1 = 0`) and emit a structured warning instead of throwing 500.

## Consequences

- Offboarding a **User** with historical records succeeds deterministically while preserving full auditability and allowing identity reuse.
- **Upgrading from pre-0025 (`0024 → 0030`) requires a short coordinated cutover window** (drain/stop pre-0025 API/Worker processes → verify pre-upgrade data prerequisites → run standalone `migrate` → start new processes). Mixed-version running with pre-0025 processes is unsupported during this transition because `0028`/`0029` convert `sys_login_logs.ip` and `sys_sessions.ip_address` in place to `inet` (incompatible with pre-0025 `text ILIKE` queries) and pre-0025 processes do not filter `sys_users.deleted_at IS NULL`.
- Subsequent additive migrations (post-0030) follow the zero-downtime rolling-deployment baseline (`pg_try_advisory_lock`, `CONCURRENTLY` with strict definition checks, `NOT VALID` + `VALIDATE CONSTRAINT`) and recover cleanly from duplicate-data failures without leaving invalid unique indexes behind.
- Standalone migrations continue to require a direct primary PostgreSQL connection (bypassing PgBouncer transaction pooling) because `pg_try_advisory_lock` is session-scoped.
