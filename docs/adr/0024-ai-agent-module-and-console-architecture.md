# ADR-0024: Standalone AI Agent Module, Console Architecture, and AI-Only Metering

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

Previously, AI-related permissions (`system:agent:chat`, `system:agent:manage-skills`) and metering (`system:metering:*`, `/system/metering`) lived inside the **System** module (`/system`), which already housed ten operational menus. At the same time, **Agent Skills** had backend CRUD routes with no Admin UI, external MCP tool integration (`@tanstack/ai-mcp`) had only a reserved package slot (`packages/agent/src/mcp`), and **Metering** mixed high-cost AI token/request quotas with low-signal internal **API Key** request counting (`api.requests`) as well as export row (`export.rows`) and storage capacity (`storage.bytes`) limits.

As the AI platform expands to include a full-page **Agent Workspace**, **Agent Skill** management, dynamic **MCP Tool Sources**, and **Agent Run** / approval visibility, keeping these surfaces under **System** overloads system administration and couples non-AI platform limits to AI feature availability (`AI_ENABLED`).

## Decision

### 1. Dedicated Top-Level `AI Agent` Module (`/agent/*`) and `agent:*` Permission Namespace

- Extract a fourth core code-owned **Permission** module (`packages/shared/src/permissions/agent.ts`, conforming to ADR-0005) with top-level directory `agent` (`routeKey: "/agent"`, `sortOrder: 15`, placed immediately after **System**).
- Migrate agent and AI metering permissions from `system:agent:*` and `system:metering:*` to the dedicated `agent:*` namespace (`agent`, `agent:chat`, `agent:skill:*`, `agent:mcp:*`, `agent:run:list`, `agent:metering:*`).
- Hide the entire **AI Agent** menu group and guard its routes whenever `AI_ENABLED=false`, consistent with the global Copilot drawer and the Account Center **Agent Memory** tab (ADR-0023).
- Personal **Agent Memory** management remains exclusively in Account Center (`/account?tab=memories`) per ADR-0023 and is not duplicated under `/agent/*`.

### 2. Five Console Surfaces Under `/agent/*`

1. **Agent Workspace (`/agent/chat`)**: Full-screen multi-thread chat workspace that coexists with the global right-hand Copilot drawer. Both surfaces share the same threads, runtime, and permissions: the drawer serves quick in-context actions from any page, while `/agent/chat` provides a dedicated workspace with persistent thread history.
2. **Agent Skills (`/agent/skills`)**: Admin CRUD interface for database-managed **Agent Skills** (`agent_skills`), wired to `/api/agents/skills` and enforcing `assertPermissionsWithinActorScope` so administrators cannot author skills requiring **Permissions** outside their own **Authorization Snapshot**.
3. **MCP Tool Sources (`/agent/mcp`)**: Admin-configured remote MCP servers powered by `@tanstack/ai-mcp` through the reserved `@workspace/agent/mcp` subpath. Strict security guardrails apply:
   - Allow only remote `http` (Streamable HTTP) and `sse` transports; forbid `stdio` in UI and API to eliminate host command execution risk.
   - Enforce SSRF protection (blocking private, loopback, link-local, and metadata IP ranges by default) with an explicit server-side environment allowlist for trusted internal gateways.
   - Encrypt authentication headers at rest with record-bound `fieldCryptoKeyRing` (ADR-0020) and never echo plaintext secrets back to the browser.
   - Provide a test-and-discover workflow that persists an administrator-approved tool allowlist per server (preventing silent upstream tool drift), applies namespace prefixes, enforces **Permission** bounds, and defaults mutating tools to human-in-the-loop approval.
4. **Agent Runs & Approvals (`/agent/runs`)**: Operational console backed directly by `agent_runs` and `agent_interrupts`, displaying run status, duration, tool calls, human-in-the-loop approval decisions (approver, original vs. edited arguments, reason), `traceId` links to Phoenix, and deep links to `/logs/audit?actorType=agent&interruptId=...`.
   - Access is filtered by RBAC **Data Scope** against `agent_threads` (`deptId` / `userId`).
   - Raw conversation transcripts are intentionally excluded from `/agent/runs` to protect **User** privacy, and `/logs/audit` remains the single immutable compliance **Audit Log** ledger.
5. **AI Metering (`/agent/metering`)**: Dedicated AI quota and daily department usage console under `/agent/metering`.

### 3. Narrow Metering to AI-Only Metrics and Retire `/system/metering`

- Scope **AI Metering** (`@workspace/metering` and `/agent/metering`) exclusively to AI metrics: `ai.requests`, `ai.tokens`, and `eval.judge`.
- Retire `/system/metering` and remove non-AI metrics from metering ledgers and rollups:
  - `api.requests` is removed; **API Key** requests rely on standard rate-limiting middleware rather than per-request quota lookups and usage event rows.
  - `export.rows` and `storage.bytes` are removed from metering and governed instead by hard **System Settings** caps (ADR-0012), decoupling export and storage governance from `AI_ENABLED`.

## Consequences

- **System** returns to core identity, organization, configuration, and platform operations without AI clutter, while all AI capabilities live under one coherent **AI Agent** group that cleanly disappears when `AI_ENABLED=false`.
- Removing `api.requests`, `export.rows`, and `storage.bytes` from metering eliminates unnecessary hot-path quota queries and ledger writes on non-AI Bearer requests and removes the `METERING_ENABLED` vs. `AI_ENABLED` visibility tension.
- Implementation requires migrating existing permission seeds, removing `/system/metering` and non-AI metric hooks (replacing export/storage limits with **System Settings** caps), adding the `@tanstack/ai-mcp` server configuration schema and guardrails, and building the five `/agent/*` routes in staged tickets.
