# 06: MCP Tool Sources Console and Generic MCP Tool/Approval UI

**What to build:** Deliver the `/agent/mcp` Admin console for registering, testing, discovering, and governing **MCP Tool Sources** without writing code, and add generic tool trace and human-in-the-loop approval rendering in the shared Agent chat UI so any approved external MCP tool displays cleanly in both `/agent/chat` and the Copilot drawer.

**Blocked by:** 05: Dynamic MCP Tool Sources Backend, Runtime Integration, and Security Guardrails

**Status:** ready-for-agent

- [ ] `/agent/mcp` renders a standard Admin page listing configured **MCP Tool Sources** with slug, name, transport badge (`http` / `sse`), endpoint URL, status (`active` / `disabled`), approved tool count, configured auth header names (never plaintext secrets), and last test result/timestamp
- [ ] Administrators with create/update permissions can add or edit an **MCP Tool Source** via form dialog/sheet supporting remote URL, transport selector (`http` / `sse` only), bounded timeout, searchable **Permission** selector, enable/disable toggle, and secure auth header management (add/replace/clear without displaying existing secret values)
- [ ] Administrators with `agent:mcp:test` permission can run "Test connection & discover tools" directly from the console, inspect discovered tool names, descriptions, and schemas, toggle individual tools in the allowlist, assign read vs. write (HITL approval) risk levels, and save the updated policy
- [ ] Deleting an **MCP Tool Source** requires explicit confirmation via confirmation dialog and immediately refreshes the list
- [ ] The shared conversation UI (used by both `/agent/chat` and the Copilot drawer) renders a generic `HitlApprovalCard` for any MCP write tool approval interrupt (displaying tool name, formatted arguments, approve/deny actions, and approval ID) and a generic `AgentToolTrace` for MCP tool executions that do not have a custom bespoke widget
- [ ] Admin component tests cover list/CRUD, secret header rotation UX, test-and-discover checklist saving, generic MCP approval & tool trace rendering, and tri-lingual `zh-CN`, `en-US`, and `ja-JP` i18n parity
