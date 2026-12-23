# 04: Agent Runs and Human-in-the-Loop Approvals Console

**What to build:** Provide an operational **Agent Run** and approval inspection console at `/agent/runs` backed directly by persisted `agent_runs` and `agent_interrupts` records, strictly enforcing RBAC **Data Scope** and privacy (never exposing raw conversation transcripts), with detail inspection of approval decisions and argument diffs plus direct links to Phoenix traces and compliance **Audit Logs**.

**Blocked by:** 01: AI Agent Permission Module, Sidebar Gate, and Full-Page Agent Workspace

**Status:** ready-for-agent

- [ ] `agent:run:list` (MENU at `/agent/runs`) is registered under the `agent` permission module and gated on `AI_ENABLED=true`
- [ ] `GET /api/agents/runs` returns a paginated list of **Agent Runs** joined with thread owner, **Department**, thread title, status, duration, start/finish timestamps, trace identifier, and interrupt summary counts, strictly filtered by RBAC **Data Scope** on thread ownership (`deptId` / `userId`) and respecting request **Time Zone** date-range boundaries
- [ ] `GET /api/agents/runs/{runId}` returns full operational metadata for one **Agent Run** within **Data Scope** (returning `404`/`403` outside scope), including ordered `agent_interrupts` records (interrupt ID, kind, tool name, status, original vs. edited arguments, decision, decision reason, approver identity, and timestamps)
- [ ] Neither endpoint queries or returns any rows or message text from `agent_messages`, verified by explicit negative integration tests confirming private chat content never appears in API payloads
- [ ] `/agent/runs` renders a standard Admin server-paginated data table with faceted status/interrupt filters (no `<Select>` inside table toolbars) and unique table preference key; selecting a row opens a detail sheet showing run timeline metadata, per-interrupt decision and argument diff, copyable `traceId` (plus external Phoenix trace link when configured), and a deep link to `/logs/audit?actorType=agent&interruptId=<id>` gated on `log:audit:list`
- [ ] Backend integration tests (including cross-department **Data Scope** isolation and transcript non-leakage), Admin component tests, tri-lingual i18n, OpenAPI check, and architecture guards all pass
