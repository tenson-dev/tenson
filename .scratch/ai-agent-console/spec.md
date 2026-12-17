# Standalone AI Agent Console, Dynamic MCP Tool Sources, and AI-Only Metering

Status: ready-for-agent
Related ADRs: ADR-0005, ADR-0008, ADR-0009, ADR-0010, ADR-0012, ADR-0020, ADR-0022, ADR-0023, ADR-0024

## Problem Statement

Today, AI-related **Permissions** and metering surfaces are scattered inside the **System** administration menu, which already contains ten operational pages. Administrators have no graphical interface to author or manage **Agent Skills**, no way to register or govern external **MCP Tool Sources** without hardcoding integrations, no operational console to review **Agent Runs** and human-in-the-loop approval records, and no dedicated full-page **Agent Workspace** for extended multi-thread conversations.

At the same time, the existing metering console mixes high-cost AI token and request quotas with low-value internal **API Key** request counting and non-AI export row and file storage limits. This adds unnecessary quota lookups and ledger writes to every non-AI Bearer request, couples platform resource caps to AI rollout state, and prevents cleanly hiding all AI surfaces when AI is disabled.

## Solution

Introduce a dedicated top-level **AI Agent** module in the Admin sidebar (placed immediately after **System**, governed by a dedicated `agent:*` **Permission** namespace) that automatically hides its entire menu group and guards all of its routes whenever AI is disabled. Consolidate five coherent operational consoles under `/agent/*`:

1. **Agent Workspace** (`/agent/chat`) — a full-page multi-thread conversation workspace that coexists with and shares threads with the global right-hand Copilot drawer.
2. **Agent Skills** (`/agent/skills`) — an Admin CRUD interface for database-managed Markdown **Agent Skills** with strict **Permission** scope enforcement.
3. **MCP Tool Sources** (`/agent/mcp`) — an Admin configuration console for dynamically registering remote Model Context Protocol servers, testing connectivity, discovering tools, approving tool allowlists, and binding RBAC **Permissions** and human-in-the-loop approval rules.
4. **Agent Runs & Approvals** (`/agent/runs`) — an operational view over persisted **Agent Runs** and human-in-the-loop interrupts filtered by **Data Scope**, linking to Phoenix traces and compliance **Audit Logs** without exposing private conversation transcripts.
5. **AI Metering** (`/agent/metering`) — an AI-only quota and daily **Department** usage console covering AI requests, AI tokens, and LLM-judge evaluations, while retiring `/system/metering` and moving non-AI export row and storage capacity caps to **System Settings**.

Personal **Agent Memory** management remains exclusively in Account Center per ADR-0023.

## User Stories

### Navigation, Permissions & Feature Gating

1. As a **User** with AI access, I want a dedicated top-level **AI Agent** menu group placed immediately after **System**, so that AI workflows are cleanly separated from core system administration.
2. As an administrator operating an environment with AI disabled, I want the entire **AI Agent** menu group to disappear from the sidebar and command palette and all `/agent/*` routes to be unavailable, so that **Users** never see broken or irrelevant AI pages.
3. As a security administrator, I want all AI capabilities governed by a dedicated `agent:*` **Permission** module in the role permission tree, so that I can grant chat, **Agent Skill** management, **MCP Tool Source** management, **Agent Run** inspection, and **AI Metering** administration independently per **Role**.
4. As a **User** being impersonated during an **Impersonation** **Session**, I want all write and chat mutations under **AI Agent** to remain blocked while **Agent Memory** remains solely in Account Center, so that my personal AI state and privileged AI configurations cannot be abused during support sessions.
5. As a **User** browsing in Simplified Chinese, English, or Japanese, I want every menu item, page heading, form label, validation error, empty state, and command-palette keyword under **AI Agent** localized consistently across all three **Locales**, so that the experience matches the rest of the Admin console.

### Agent Workspace (`/agent/chat`) & Copilot Drawer Coexistence

6. As a **User** with chat **Permission**, I want to open a full-page **Agent Workspace** at `/agent/chat` with a persistent thread list sidebar and wide conversation viewport, so that I can conduct extended, multi-step analysis without feeling cramped in a narrow drawer.
7. As a **User** working in the **Agent Workspace**, I want to switch between recent threads, create a new conversation, rename a thread, and delete an obsolete thread, so that I can keep long-running work organized.
8. As a **User** navigating anywhere in the Admin dashboard, I want the global right-hand Copilot drawer to remain available and share the exact same conversation threads and active run resumption with `/agent/chat`, so that I can ask quick in-context questions from any page or continue the same thread in full screen.
9. As a **User** sending messages in the **Agent Workspace**, I want streaming responses, reasoning traces, Markdown formatting, human-in-the-loop forms and approval cards, export job cards, reply copy, and thumbs-up/down feedback to behave identically to the Copilot drawer, so that there is no behavioral drift between the two surfaces.
10. As a **User** opening `/agent/chat` or the Copilot drawer, I want a clean empty state without hardcoded tool-specific prompt chips and without any duplicate memory-management controls, so that I only see actions valid for my **Permissions** and manage **Agent Memory** solely in Account Center.

### Agent Skills Management (`/agent/skills`)

11. As an administrator with **Agent Skill** management **Permission**, I want to view all editable database-backed **Agent Skills** with their slug, name, status, required **Permissions**, and last updated timestamp, so that I can audit active operational procedures.
12. As an administrator, I want to create and edit an **Agent Skill** with slug validation, Markdown procedure content, active/disabled status toggle, and a searchable multi-select **Permission** picker, so that business workflows can evolve without deploying code.
13. As an administrator, I want the system to reject saving an **Agent Skill** with a reserved built-in slug or with any required **Permission** outside my own **Authorization Snapshot**, so that lower-privileged operators cannot escalate privileges through procedural instructions.
14. As an administrator, I want to delete an obsolete **Agent Skill** only after explicit confirmation, so that accidental clicks cannot remove active workflows.
15. As a **User** chatting with the assistant, I want active database **Agent Skills** whose required **Permissions** are satisfied by my **Authorization Snapshot** to become immediately available on subsequent runs while disabled or unauthorized skills stay hidden, so that runtime behavior always reflects current governance.

### Dynamic MCP Tool Sources (`/agent/mcp`)

16. As an administrator with MCP management **Permission**, I want to register a remote **MCP Tool Source** in the Admin UI using Streamable HTTP (`http`) or Server-Sent Events (`sse`) transport, so that I can integrate AI gateways or external MCP servers without modifying application code.
17. As a security engineer, I want the system to reject any `stdio` or local command transport in both API validation and UI options, so that background configuration can never be exploited for host command execution.
18. As a security engineer, I want every **MCP Tool Source** URL validated against SSRF rules (blocking loopback, private RFC1918, link-local, metadata, and internal domains by default) while allowing operators to opt in trusted internal gateways via an explicit server-side environment allowlist, so that self-hosted gateways work safely without opening SSRF vectors.
19. As a security engineer, I want custom authentication headers for an **MCP Tool Source** encrypted at rest with record-bound field encryption, never echoed back in plaintext on read responses, and redacted from **Audit Logs** and structured logs, so that gateway tokens remain protected.
20. As an administrator configuring an **MCP Tool Source**, I want a "Test connection & discover tools" action that connects to the remote MCP endpoint and previews all exposed tool names, descriptions, and input parameter schemas, so that I can verify connectivity before enabling the source.
21. As a security administrator, I want each **MCP Tool Source** to enforce an explicit administrator-approved tool allowlist with per-tool or default risk classification (read-only vs. write requiring human-in-the-loop approval), so that silent upstream tool additions or description drift on a remote MCP server can never execute unapproved actions.
22. As a security administrator, I want every **MCP Tool Source** bound to required RBAC **Permissions** validated against the editor's own **Authorization Snapshot**, so that external tools are only exposed to **Users** who already hold the required **Permissions**.
23. As a **User** chatting with the assistant, I want authorized tools from active **MCP Tool Sources** to be dynamically discovered and invoked with namespaced tool identifiers, bounded timeouts, automatic connection cleanup, audit recording, and human-in-the-loop confirmation for mutating tools, so that external gateway tools feel native and safe.
24. As an administrator, I want to enable, disable, edit, rotate auth headers on, or delete an **MCP Tool Source** with confirmation and audit logging, so that misbehaving external servers can be isolated immediately.

### Agent Runs & Approvals Console (`/agent/runs`)

25. As a **Department** manager or administrator with run inspection **Permission**, I want to browse a paginated, filterable table of **Agent Runs** (by status, date range, and **User**/**Department** within my **Data Scope**), showing run ID, status, actor, **Department**, thread title, duration, start time, and interrupt summary, so that I can monitor operational execution health.
26. As an administrator inspecting an **Agent Run**, I want to open a detail drawer showing its associated human-in-the-loop interrupts (`agent_interrupts`)—including interrupt kind, tool name, original vs. edited arguments, approver, decision, decision reason, and timestamps—so that I can review why sensitive actions were approved, denied, or cancelled.
27. As an operator investigating an anomaly, I want one-click links from an **Agent Run** detail view to the corresponding Phoenix trace (when configured via `traceId`) and to the filtered compliance **Audit Log** (`/logs/audit?actorType=agent&interruptId=...`), so that I can correlate operational runs with traces and immutable compliance records without duplicating the audit table.
28. As a **User**, I want `/agent/runs` to enforce **Data Scope** and strictly exclude raw conversation message transcripts, so that operational oversight never turns into unrestricted surveillance of private chat text.

### AI-Only Metering (`/agent/metering`) & Platform Resource Caps

29. As an administrator with **AI Metering** **Permission**, I want to manage quotas and view 30-day daily **Department** usage charts at `/agent/metering` exclusively for AI metrics (`ai.requests`, `ai.tokens`, and `eval.judge`), so that AI budget governance lives alongside the rest of the **AI Agent** console.
30. As an administrator, I want `/system/metering` retired and removed from the **System** menu, so that there is only one canonical metering console with zero redundant views.
31. As a platform engineer, I want `api.requests` removed from metering entirely so that Bearer **API Key** requests no longer pay a hot-path quota query or write usage ledger rows and instead rely solely on standard rate-limiting middleware, keeping API performance lean.
32. As an administrator, I want Excel export row limits and file storage capacity caps removed from metering and managed instead as clear hard limits in **System Settings** (under `/system/settings`), so that export and storage safety limits remain enforceable even when AI is disabled without maintaining usage event ledgers for them.

## Implementation Decisions

### 1. Permission Module, Menu Tree, and AI Capability Gating

- **New Core Permission Module**: Extract a fourth core permission module for `agent` in the shared permissions package (alongside `system`, `log`, and `monitor`), conforming to ADR-0005. Assign top-level directory `agent` with route key `/agent` and `sortOrder: 15` (immediately after **System**).
- **Clean `agent:*` Permission Namespace**: Migrate legacy `system:agent:*` and `system:metering:*` codes to the `agent` module and remove them from the `system` module:
  - Directory: `agent` (`/agent`)
  - Chat / Workspace: `agent:chat` (MENU at `/agent/chat`)
  - Skills: `agent:skill:list` (MENU at `/agent/skills`), plus ACTIONs `agent:skill:create`, `agent:skill:update`, `agent:skill:delete`
  - MCP Tool Sources: `agent:mcp:list` (MENU at `/agent/mcp`), plus ACTIONs `agent:mcp:create`, `agent:mcp:update`, `agent:mcp:delete`, `agent:mcp:test`
  - Agent Runs: `agent:run:list` (MENU at `/agent/runs`)
  - AI Metering: `agent:metering:list` (MENU at `/agent/metering`), plus ACTIONs `agent:metering:create`, `agent:metering:update`, `agent:metering:delete`
- **Audit Module Registration**: Register `agent:` in the permission module's audit action module list and remove `system:agent:` and `system:metering:` from the `system` audit module list so **Audit Log** filters stay accurate.
- **Idempotent Permission Seed & Cleanup**: Ensure the permission seed upserts all new `agent:*` permissions and cleans up or migrates removed `system:agent:*` / `system:metering:*` permission entries cleanly on the feature branch.
- **Runtime `AI_ENABLED` Visibility Gate**:
  - Fetch `/api/auth-config` (already cached in the Admin shell) and filter out the `/agent` menu group (both sidebar and Cmd+K command palette) whenever `aiEnabled !== true`.
  - Guard all `/agent/*` routes so navigating directly to any `/agent/*` URL when `AI_ENABLED=false` renders a clear disabled/unavailable state or redirects cleanly instead of firing failing API requests.
  - On the API side, mount all `/api/agents/*` and `/api/metering/*` routes only when `AI_ENABLED=true` (and for metering, when `METERING_ENABLED` is not explicitly disabled).
- **Account Center Boundary Preserved**: Keep **Agent Memory** exclusively at `/account?tab=memories` (ADR-0023), updating its permission check from `system:agent:chat` to `agent:chat`.

### 2. AI-Only Metering Narrowing & System Settings Hard Caps

- **Metering Metric Narrowing**: Restrict `METRIC_CODES` in the shared metering package exclusively to `ai.requests`, `ai.tokens`, and `eval.judge`. Remove `api.requests`, `export.rows`, and `storage.bytes` from metering schemas, policies, UI selectors, and daily usage rollups.
- **Bearer API Key Hot Path Simplification**: Remove metering quota checks and `usage_events` recording from the Bearer **API Key** middleware and API key authentication lookup; retain existing rate-limiting middleware and last-used tracking.
- **Hard Caps via System Settings (ADR-0012)**:
  - Add typed `strict-db` **System Settings** (e.g., under the existing operational/retention or a dedicated storage/transfer group in the settings registry) for maximum export row count per **Export Job** / synchronous export and maximum total (or per-**Department**) managed file storage bytes, with sensible defaults (`0` or explicit default representing unlimited when not configured, or documented default cap).
  - Replace the export and storage metering quota checks with direct enforcement against these **System Settings** values, returning clear domain validation / limit-exceeded errors without writing metering ledger rows.
  - Keep existing export/storage security and retention invariants intact (ADR-0013, ADR-0014, ADR-0016, ADR-0017).
- **Retire `/system/metering`**: Remove the `/system/metering` route and menu entry; move the AI-scoped metering UI (quota table, quota dialog, and 30-day department AI usage chart) to `/agent/metering` using `agent:metering:*` permissions.

### 3. Shared Chat Core & Full-Page Agent Workspace (`/agent/chat`)

- **Shared Conversation Core**: Factor the conversation hook, part renderers, tool renderers, interrupt cards, and message stream components out of the right-hand Copilot drawer into a shared internal Agent chat module so both the global Copilot drawer and `/agent/chat` share one implementation with zero duplicated rendering logic.
- **Full-Page Workspace Layout**: Render `/agent/chat` inside the dashboard layout with a responsive two-pane structure:
  - Left thread list pane: lists recent threads (`GET /api/agents/copilot/threads`), supports creating a new thread, inline/dialog renaming (`PATCH /api/agents/copilot/threads/{threadId}`), and confirmed deletion (`DELETE /api/agents/copilot/threads/{threadId}`).
  - Right conversation pane: full-height message stream, active run resumption, HITL interrupt cards, and composer.
  - Keep the global right-hand Copilot drawer accessible from Cmd+K / header and invalidate shared thread queries when threads are created, renamed, or deleted on either surface.

### 4. Agent Skills Admin Console (`/agent/skills`)

- **API Alignment**: Reuse existing `/api/agents/skills` CRUD routes (`GET`, `POST`, `PUT /{slug}`, `DELETE /{slug}`), updating their policy from `system:agent:manage-skills` to granular `agent:skill:list`, `agent:skill:create`, `agent:skill:update`, and `agent:skill:delete` (preserving `blockImpersonation: true`, `assertPermissionsWithinActorScope`, and audit logging).
- **Admin UI**: Provide a standard Admin page with a data table listing editable **Agent Skills**, status badges (`active` / `disabled`), required permission count/tags, and updated timestamps; a create/edit sheet or dialog with slug format validation, Markdown content editor/textarea, status switch, and grouped searchable **Permission** selector (reusing existing permission tree/selector patterns); and confirmed deletion via `ConfirmActionDialog`.

### 5. Dynamic MCP Tool Sources (`/agent/mcp` & `@workspace/agent/mcp`)

- **Dependency & Subpath Activation**: Enable `@tanstack/ai-mcp` in the workspace catalog and remove the pnpm override that previously blocked it. Implement the server-only MCP loader inside the reserved `@workspace/agent/mcp` subpath (ensuring architecture tests continue to forbid any browser/admin bundle from importing `@workspace/agent/mcp` or `@tanstack/ai-mcp`).
- **Database Schema (`agent_mcp_servers`)**: Add a Drizzle migration and table storing:
  - `id` (bigserial primary key)
  - `slug` (unique text identifier, kebab-case, used as tool namespace prefix)
  - `name` (display name)
  - `description` (optional text)
  - `transport` (enum `"http" | "sse"` — `stdio` is excluded at schema, API, and DB layers)
  - `url` (text, remote endpoint URL)
  - `authHeadersEncrypted` (nullable text, JSON map of header name → value encrypted via ADR-0020 record-bound AES-256-GCM AAD using `fieldCryptoKeyRing`)
  - `authHeaderNames` (text array storing configured header names only, so UI can display which headers are set without decrypting/returning values)
  - `requiredPermissions` (text array of `PermissionCode`)
  - `agentIds` (text array, currently constrained to `["copilot"]`)
  - `toolPolicy` (jsonb storing administrator-approved tool allowlist entries: tool name, enabled flag, risk level `"read" | "write"`, cached description/schema metadata, and `discoveredAt` timestamp)
  - `timeoutMs` (integer bounded within safe limits, e.g. 1,000–30,000 ms)
  - `status` (enum `"active" | "disabled"`, default `"disabled"`)
  - `lastTestedAt` (nullable timestamptz) and `lastTestError` (nullable text)
  - `createdAt`, `updatedAt` (timestamptz)
- **Security & Network Guardrails**:
  - Reuse and generalize the SSRF validation engine from outbound webhooks so both URL save-time checks and runtime/test connection attempts validate scheme (`http:` / `https:`), forbid embedded credentials, resolve DNS, and reject loopback, RFC1918 private, link-local, metadata, and internal hostnames by default.
  - Add an optional server-side environment variable (`AI_MCP_ALLOWED_HOSTS`, comma-separated hostnames or `host:port` patterns) that explicitly permits trusted internal MCP gateways without disabling SSRF protection globally.
  - Enforce `assertPermissionsWithinActorScope` on `requiredPermissions` and `blockImpersonation: true` on all MCP management and test endpoints.
  - Redact `authHeaders` from **Audit Logs** and structured logs; rotate/clear headers cleanly without echoing plaintext back to clients.
- **API Contracts (`/api/agents/mcp-servers`)**:
  - `GET /api/agents/mcp-servers` (`agent:mcp:list`) — list servers visible within actor's permission scope, returning `authHeaderNames` instead of secret values.
  - `POST /api/agents/mcp-servers` (`agent:mcp:create`, audited, `omitRequestBody: true`) — create a disabled-by-default server after URL/SSRF and permission-scope validation.
  - `PUT /api/agents/mcp-servers/{slug}` (`agent:mcp:update`, audited, `omitRequestBody: true`) — update server metadata, optionally replace/clear encrypted auth headers, and persist approved `toolPolicy`.
  - `DELETE /api/agents/mcp-servers/{slug}` (`agent:mcp:delete`, audited) — delete server configuration.
  - `POST /api/agents/mcp-servers/{slug}/test` (`agent:mcp:test`, audited) — connect via `@tanstack/ai-mcp` with bounded timeout, execute tool discovery, persist `lastTestedAt` / `lastTestError`, and return the discovered tool list (names, descriptions, input schemas) alongside existing approval selections so the administrator can review and save the allowlist.
- **Runtime Dynamic Tool Assembly**:
  - At chat run startup, load `active` MCP servers whose `agentIds` include the active agent and whose `requiredPermissions` are satisfied by the acting **User**'s **Authorization Snapshot**, and that have at least one approved tool in `toolPolicy`.
  - Connect to matching servers with bounded timeout (isolating failures per server so one unreachable MCP gateway logs a warning and degrades gracefully without crashing the entire chat run), filter discovered tools strictly against the administrator-approved allowlist, prefix each tool name as `mcp__<slug>__<toolName>` to prevent collisions with built-in tools, attach RBAC permission enforcement and audit hooks, and mark `riskLevel: "write"` tools with `needsApproval: true` so they flow through the existing human-in-the-loop approval UI (`HitlApprovalCard`).
  - Always close MCP client connections in a `finally` / async disposal block when the run completes, errors, or is cancelled.
- **Generic Tool & Approval Rendering**:
  - Update the Copilot / Workspace UI to render a clean generic `HitlApprovalCard` for any approved MCP write tool (displaying namespaced tool name, arguments, approve/deny controls, and approval ID) and a generic `AgentToolTrace` summary for MCP tool executions when no bespoke tool card is registered.

### 6. Agent Runs & Approvals Operational Console (`/agent/runs`)

- **API Contracts (`/api/agents/runs`)**:
  - `GET /api/agents/runs` (`agent:run:list`) — paginated list joining `agent_runs`, `agent_threads`, `sys_users`, `sys_departments`, and aggregated counts/summaries from `agent_interrupts`. Enforces RBAC **Data Scope** (`withDataScope`) against `agent_threads.deptId` and `agent_threads.userId`. Supports filters for status, date range (using request **Time Zone** boundaries per ADR-0009), user/department search, and has-interrupts flag.
  - `GET /api/agents/runs/{runId}` (`agent:run:list`) — returns full operational metadata for one **Agent Run** within **Data Scope**, including `runId`, `parentRunId`, `threadId`, `threadTitle`, `agentId`, actor info, `status`, `startedAt`, `finishedAt`, `traceId`, optional Phoenix trace URL (if configured safely on server/public metadata or copyable `traceId`), and ordered list of `agent_interrupts` (interrupt ID, kind, tool name, status, originalArgs, editedArgs, decision, decisionReason, approver name, timestamps).
  - **Privacy Invariant**: Neither endpoint reads or returns rows from `agent_messages` or raw user/assistant conversation text.
- **Admin UI**:
  - Server-paginated `ServerDataTable` following Admin table conventions (`DataTableFacetedFilter` in toolbar, no `<Select>` in table toolbars, unique `preferenceKey`).
  - Clicking a row opens a detail `Sheet` displaying run timeline metadata, each HITL interrupt's decision and argument diff, copyable `traceId`, and a direct link to `/logs/audit?actorType=agent&interruptId=<id>` (visible when the operator also holds `log:audit:list`).

## Testing Decisions

### What Makes a Good Test

- Tests must verify **observable external behavior** at the highest practical boundary (HTTP responses, database state transitions, permission/Data Scope rejections, rendered DOM interactions, and accessibility semantics), never internal helper functions or private implementation details.
- Security invariants (SSRF blocking, `stdio` rejection, secret non-disclosure, permission escalation prevention, impersonation blocking, Data Scope isolation, transcript non-leakage, and unapproved MCP tool rejection) must each have dedicated negative test cases that fail if the guard is removed.

### Modules & Seams Under Test

1. **Backend HTTP + Real Store Integration Seam** (`createAppWithRuntime` against Testcontainers PostgreSQL and Redis — highest server seam):
   - **Permission & Gating**: Verify `agent:*` permissions enforce access control across all endpoints, `AI_ENABLED=false` unmounts `/api/agents/*` and `/api/metering/*`, and impersonated sessions are rejected on all write/chat/test routes.
   - **AI-Only Metering & System Settings Caps**: Verify metering accepts only `ai.requests`, `ai.tokens`, and `eval.judge` and rejects retired metrics; verify Bearer **API Key** requests no longer hit metering or create `usage_events`; verify export row caps and storage byte caps enforce configured **System Settings** limits directly on export and file upload endpoints.
   - **Agent Skills**: Update integration tests to verify granular `agent:skill:*` permissions, reserved slug rejection, and `assertPermissionsWithinActorScope`.
   - **MCP Tool Sources (with ephemeral local HTTP/SSE test MCP server seam)**: Spin up an in-process ephemeral HTTP MCP server on a local port in tests (explicitly allowed via `AI_MCP_ALLOWED_HOSTS` for happy-path tests, and without allowlist for SSRF rejection tests) to verify end-to-end CRUD, encrypted header persistence without plaintext echo, `stdio` rejection, SSRF blocking, live tool discovery, allowlist filtering (ignoring unapproved upstream tools), namespaced tool execution inside a chat run, HITL approval pause/resume for write tools, graceful degradation when a configured MCP server is unreachable, and connection cleanup.
   - **Agent Runs & Approvals**: Verify `/api/agents/runs` and `/api/agents/runs/{runId}` return accurate run + interrupt records, strictly enforce **Data Scope** across departments/users, and never leak `agent_messages` text.
2. **Frontend Admin Interaction Seam** (MSW API server + `@testing-library/react`):
   - Sidebar & command palette visibility of the **AI Agent** group under `AI_ENABLED` true/false and granular `agent:*` permissions, plus absence of `/system/metering`.
   - `/agent/chat` full-page thread creation, switching, renaming, deletion, streaming, and coexistence with the Copilot drawer.
   - `/agent/skills`, `/agent/mcp` (including test-and-discover tool checklist and secret header UX), `/agent/runs` (list filtering, detail drawer, interrupt diff, audit link), and `/agent/metering` (AI-only metrics).
3. **Architecture, Contract & i18n Guard Seam**:
   - Shared permission registry & menu keyword/icon compile-time checks, bundle boundary checks confirming `@workspace/agent/mcp` and `@tanstack/ai-mcp` never enter client or SSR admin bundles, `pnpm openapi:check`, `pnpm i18n:check`, and `GLOSSARY.md` terminology checks.

### Prior Art in the Codebase

- Backend integration tests: existing agent chat, agent skills, metering, transfer quotas, outbound webhooks (SSRF + encrypted secrets), and system settings integration test suites.
- Frontend component tests: existing Copilot drawer, Account Center memories panel, command menu, system metering, and audit diff sheet tests.
- Architecture guards: existing source, bundle, dependency, and OpenAPI contract test suites.

## Out of Scope

- **Multimodal Chat Attachments** (image/document/audio upload inside Copilot or `/agent/chat`) — deferred to a separate specification.
- **Built-in Web Search or Deep Research Orchestration** — external search can be connected later via an **MCP Tool Source** without bespoke search-provider code in this spec.
- **Local `stdio` MCP Servers or Host Shell / Code Execution Sandboxes** (`@tanstack/ai-code-mode`) — explicitly excluded for security.
- **Multi-Tenant (`tenant_id` / RLS) Partitioning** — follows ADR-0006 single-tenant-first baseline.
- **Moving or Duplicating Personal Agent Memory** — remains exclusively in Account Center (`/account?tab=memories`) per ADR-0023.
- **Live Inline Chat Transcript Viewer Inside `/agent/runs`** — intentionally omitted to protect **User** privacy.

## Further Notes

- Because this work lands on an unreleased feature branch (`feat/metering-and-agent-platform`), migrating permission codes from `system:agent:*` and `system:metering:*` to `agent:*` and retiring non-AI metering metrics requires no legacy production data backfill; updating the idempotent permission seed, Drizzle migration, OpenAPI contract, and tri-lingual docs (`apps/web`) in lockstep keeps the repository clean before first release.
- When implementing `/agent/mcp`, preserve strict compatibility with existing `AgentRuntime` interfaces so MCP tool loading remains an optional pluggable capability under `@workspace/agent/mcp`.
