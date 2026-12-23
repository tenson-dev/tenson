# 03: Agent Skills Management Console

**What to build:** Upgrade **Agent Skill** management routes from a single coarse permission to granular `agent:skill:{list,create,update,delete}` permissions and deliver the `/agent/skills` Admin console so authorized administrators can list, author, edit, toggle, and delete database-managed Markdown **Agent Skills** without exceeding their own **Authorization Snapshot**.

**Blocked by:** 01: AI Agent Permission Module, Sidebar Gate, and Full-Page Agent Workspace

**Status:** ready-for-agent

- [ ] `agent:skill:list` (MENU at `/agent/skills`) and actions `agent:skill:create`, `agent:skill:update`, and `agent:skill:delete` are registered under the `agent` permission module, and legacy `system:agent:manage-skills` is removed
- [ ] Backend `/api/agents/skills` endpoints enforce granular `agent:skill:*` permissions, block **Impersonation**, reject reserved built-in skill slugs, enforce actor-scope permission checks (`assertPermissionsWithinActorScope`) on create and update, and record audited mutations without leaking full procedure bodies when omitted
- [ ] Opening `/agent/skills` displays a server-backed data table of editable **Agent Skills** showing slug, name, status badge (`active` / `disabled`), required **Permissions**, and updated timestamp formatted in the **User**'s **Time Zone**
- [ ] Administrators with create/update permissions can author or edit an **Agent Skill** with kebab-case slug validation, description, Markdown procedure editor, active/disabled switch, and searchable grouped **Permission** selector constrained to grantable permissions
- [ ] Deleting an **Agent Skill** requires explicit confirmation via confirmation dialog and refreshes the table cleanly; active skills within a **User**'s **Authorization Snapshot** immediately appear in `/api/agents/copilot/skills` while disabled or unauthorized skills stay hidden
- [ ] Backend integration tests, Admin component tests, tri-lingual i18n (`zh-CN`, `en-US`, `ja-JP`), OpenAPI contract check, and architecture checks all pass
