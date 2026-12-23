# 01: AI Agent Permission Module, Sidebar Gate, and Full-Page Agent Workspace

**What to build:** Introduce the standalone top-level **AI Agent** permission module and navigation group (`/agent`, ordered immediately after **System**), hide the entire group and guard all `/agent/*` routes whenever AI is disabled, migrate chat access to `agent:chat` (updating the Copilot drawer and Account Center **Agent Memory** gate), extract a shared conversation core, and deliver the full-page **Agent Workspace** (`/agent/chat`) with thread listing, creation, switching, renaming, and confirmed deletion coexisting with the global right-hand Copilot drawer.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A dedicated `agent` core permission module is registered alongside `system`, `log`, and `monitor` with top-level directory `agent` (`/agent`, `sortOrder: 15`) and leaf menu `agent:chat` (`/agent/chat`), and the idempotent permission seed upserts the new codes and removes obsolete `system:agent:chat` entries cleanly
- [ ] The `agent:` audit action module is registered in the shared permission registry while legacy `system:agent:` entries are cleaned up where migrated
- [ ] All chat, thread, feedback, and **Agent Memory** API routes plus Account Center **Agent Memory** visibility checks enforce `agent:chat` (still blocking **Impersonation**) instead of `system:agent:chat`
- [ ] When `AI_ENABLED=false`, the entire **AI Agent** menu group is omitted from both the Admin sidebar and the Cmd+K command palette, and visiting `/agent/chat` directly renders an unavailable state or cleanly prevents failed chat API calls
- [ ] Opening `/agent/chat` with `agent:chat` permission renders a responsive two-pane **Agent Workspace** with a recent threads sidebar (new conversation, switch thread, rename thread, confirmed delete thread) and a full-height conversation viewport
- [ ] The Copilot drawer and `/agent/chat` share one conversation core (streaming text with safe Markdown, reasoning traces, export job cards, HITL forms and approvals, copy button, feedback controls, auto-scroll, and clean empty state without hardcoded suggestions or duplicate memory controls), and thread mutations on either surface stay synchronized
- [ ] Tri-lingual `zh-CN`, `en-US`, and `ja-JP` labels, page titles, breadcrumbs, and Cmd+K keywords are complete and pass i18n, OpenAPI, typecheck, lint, architecture, and unit/component tests
