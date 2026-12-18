# 07: Tri-Lingual Documentation, Contract Alignment, and Full Verification

**What to build:** Update tri-lingual documentation across the documentation site to reflect the standalone **AI Agent** console, **AI Metering** scope, **System Settings** export/storage caps, and **MCP Tool Sources**, and complete full cross-workspace contract, bundle boundary, architecture, and regression verification.

**Blocked by:** 02: AI-Only Metering Migration, System Settings Export/Storage Caps, and Retirement of System Metering; 03: Agent Skills Management Console; 04: Agent Runs and Human-in-the-Loop Approvals Console; 06: MCP Tool Sources Console and Generic MCP Tool/Approval UI

**Status:** ready-for-agent

- [ ] Tri-lingual documentation (`zh-CN`, `en-US`, `ja-JP`) in the Web docs site accurately documents the standalone **AI Agent** menu group (`/agent/*`), `agent:*` permissions, **Agent Workspace** + Copilot drawer coexistence, **Agent Skills** console, **MCP Tool Sources** setup and security guardrails (`AI_MCP_ALLOWED_HOSTS`), **Agent Runs** Data Scope and privacy boundary, AI-only **AI Metering** (`/agent/metering`), and **System Settings** export/storage hard caps (removing stale references to `/system/metering` and `api.requests` quotas)
- [ ] `pnpm openapi:check` passes with generated client types completely synchronized with all new and updated `/api/agents/*` and `/api/metering/*` contracts
- [ ] `pnpm check` (formatting, type-aware lint, architecture tests, all workspace typechecks, and `pnpm i18n:check`) passes with zero errors or warnings
- [ ] Production builds and build boundary tests pass for Admin (`build` + `test:build`, confirming `@workspace/agent/mcp` and `@tanstack/ai-mcp` stay excluded from client and SSR bundles) and Web docs (`build`)
- [ ] Full unit and integration test suites across affected workspaces (`@workspace/shared`, `@workspace/metering`, `@workspace/agent`, `@workspace/ui`, `apps/api`, `apps/admin`) pass cleanly
