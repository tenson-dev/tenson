# 01: 多 Agent 定义管理与 Workspace 切换

**What to build:** 解除平台当前对单一内置 `copilot` 智能体的硬编码限制，让拥有管理 **Permission** 的管理员能够在后台创建、编辑、启停和删除多个面向不同业务角色的自定义 Agent（配置唯一 slug、显示名称、简介、System Prompt、可选默认对话模型/推理强度覆盖、允许使用的内置工具子集、关联 **Agent Skill** / **MCP Tool Source** 与可见 **Role** 列表），同时保护系统内置 `copilot` 不可被删除。普通 **User** 在 **Agent Workspace** 中可以看到自己有权访问的已启用 Agent 列表并自由切换发起新会话，不同 Agent 的历史会话清晰归属与隔离，右侧全局 Copilot 抽屉保持继续使用 `copilot` 入口且不受破坏。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 `agent_definitions` 数据表与内置 `copilot` 种子记录，放宽 `agent_skills` 与 `agent_mcp_servers` 的 `agentIds` 静态单值限制使其可关联任意已注册 Agent slug
- [ ] 在 `agent` 权限模块下新增 `agent:definition:*`（列表、创建、更新、删除）**Permission** 及对应审计模块配置，所有变更接口强制 `blockImpersonation: true` 并记录合规 **Audit Log**
- [ ] 管理员编辑 Agent 所绑定的工具、**Agent Skill** 或 **MCP Tool Source** 时强制执行 `assertPermissionsWithinActorScope`；运行时路由 `/api/agents/{agentId}/*` 动态解析目标 Agent，对未启用或无权访问的 Agent 返回 403/404，且每次运行的工具与技能严格取“Agent 允许集 ∩ 当前 **User** 的 **Authorization Snapshot**”交集
- [ ] 保护内置 `copilot` 定义禁止删除（允许管理员在受控范围内调整其附加配置），并保证既有历史会话与外部调用无缝兼容
- [ ] Admin 提供多 Agent 定义管理页（列表、状态徽标、新建/编辑抽屉、关联技能/MCP/工具与可见 **Role** 选择器、确认删除），**Agent Workspace** 支持按当前 **User** 权限展示可切换的 Agent 选择器并隔离会话列表
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试（涵盖多 Agent CRUD、权限交集、越权配置拦截、内置防删、跨 Agent 会话隔离）及 Admin 组件测试验证
