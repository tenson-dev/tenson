# ADR-0022: Log Export, Cold Archive Before Purge, and Outbound Webhooks

- **Status:** Accepted
- **Date:** 2026-12-15

## Context

**Audit Logs** and **Login Logs** are critical compliance artifacts. Previously, operators could only inspect them in paginated tables, and the built-in expired-log cleanup **Scheduled Job** permanently deleted expired rows without exporting them to durable cold storage. Separately, integrating external SIEM, IM, or workflow systems required polling APIs because the platform lacked an **Outbound Webhook** event delivery mechanism.

## Decision

### 1. Audit Log & Login Log Export (Unified Excel Pipeline)

- Register `audit_logs` and `login_logs` in `EXPORT_BIZ_TYPES` and `sys_export_biz_types` (migration `0035_add_outbound_webhooks.sql`), reusing ADR-0013 and ADR-0014's unified Excel export pipeline (`POST /api/logs/audit/export` and `POST /api/logs/login/export`).
- Enforce dedicated **Permissions** (`log:audit:export` and `log:login:export`), owner-only Export Job download isolation, keyset cursor batching, and automatic sync-to-async fallback via BullMQ when row count exceeds the configured threshold.
- Keep `AUDIT_LOG_EXPORT_COLUMNS` and `LOGIN_LOG_EXPORT_COLUMNS` aligned with the Admin table column IDs (`actor` expands to actor display name, username, and **Impersonation** actor).

### 2. Cold Archive Before Purge (Zero-Loss Retention)

- Add two `strict-db` **System Settings** under the log retention group: `sys.log.coldArchiveEnabled` (boolean, default `false`) and `sys.log.coldArchivePrefix` (string, default `"archives/logs"`).
- When enabled during `executeExpiredLogsCleanup` (non-`dryRun`), each expired batch of **Audit Logs** or **Login Logs** is serialized as NDJSON, compressed with gzip (`.ndjson.gz`), hashed with SHA-256, and uploaded together with a `.manifest.json` file (recording `version`, `kind`, `archiveKey`, `rowCount`, `minId`, `maxId`, `compressedBytes`, `sha256`, `archivedAt`) to private object storage **before** issuing the SQL `DELETE`.
- If object storage is not configured or any archive upload fails, deletion of that batch is aborted and the table cleanup fails, guaranteeing zero log loss.

### 3. Outbound Webhooks (HMAC-SHA256, SSRF Guard, BullMQ Retries, Dead-Letter & Replay)

- Persist subscriptions (`sys_webhook_subscriptions`) and deliveries (`sys_webhook_deliveries`) in PostgreSQL.
- Encrypt each signing secret (`whsec_*`) at rest using ADR-0020 record-bound AES-256-GCM AAD (`{ table: "sys_webhook_subscriptions", column: "secret_encrypted", recordId }`), return the plaintext secret only once on creation and secret rotation (with `Cache-Control: no-store`), and redact `signingSecret` / `webhookSecret` in Audit Logs and structured logs.
- Enforce SSRF protection on both subscription write/update and delivery execution: allow only `http:` / `https:`, forbid embedded credentials, reject `localhost`/`*.local`/`*.internal`, resolve DNS and block loopback, RFC1918 private, link-local/metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT, multicast, ULA, and IPv4-mapped private IPv6 ranges, and disable HTTP redirects (`redirect: "manual"`).
- Dispatch domain events (`user.*`, `role.*`, `department.*`, `notice.published`) after database writes commit into the dedicated BullMQ queue `webhook-deliveries`. Sign requests with `X-Webhook-Signature: t=<unix-sec>,v1=<hmac-sha256(timestamp.rawBody)>` alongside `X-Webhook-Event`, `X-Webhook-Delivery-Id`, and `X-Webhook-Timestamp`.
- Apply bounded timeouts (`AbortSignal.timeout`) and exponential backoff retries; once `maxAttempts` is exhausted, transition deliveries to `dead_letter`, increment `consecutive_failures`, and expose manual replay (`POST /api/webhooks/deliveries/:id/replay`, gated by `system:webhook:replay` and audited).

## Consequences

- Operators can export filtered or selected compliance logs with the same sync/async UX and owner isolation as User exports.
- Enabling cold archive ensures expired logs are verifiably archived with checksums before any destructive purge.
- External systems receive verifiable, retryable domain events without exposing internal network targets or leaking signing secrets in databases or logs.
