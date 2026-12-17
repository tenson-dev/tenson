# 04: 权限原生 Skills、Subagents 与场景 A（Data Scope 查数 + 异步 Export Job 卡片）

**What to build:** 为 Agent 赋能按 **Permission** 渐进式披露的业务 SOP Skills、分层工具发现与原生 Subagents 协同能力，并落地首个端到端业务闭环示范场景（场景 A）：**User** 用自然语言要求“按部门合规规范查近 7 天已封禁用户并导出 Excel”时，Agent 自动加载受权业务 SOP Skill、经五级 **Data Scope** 安全查询并校验 `export.rows` 配额、派发既有异步 **Export Job**，通过 `resultMetadata` 在对话中呈现不占模型上下文的导出卡片，并联动既有实时 SSE 通知推送导出完成与下载入口。

**Blocked by:** 02: Excel 导出与 File 存储配额联动接入, 03: 权限原生 Agent 对话首条主链路与最小副驾驶抽屉

**Status:** resolved

- [x] 通过 Drizzle Schema 与迁移新增 `agent_skills` 表，实现基于 `@tanstack/ai-skills` 的代码源（读取随 `@workspace/agent` 打包的内置 SOP）与数据库源双来源组装；目录生成与 `load_skill` 执行双次校验 **User** 有效 **Permissions**，严禁运行时直接执行 Skill 目录内未知本地脚本
- [x] 落地 `LazyToolManager` 分层工具发现、原生 Subagents（`defineAgent` 挂载与父级 Token 用量自动汇总）以及按 `userId` / `deptPath` 隔离缓存键且保留 `resultMetadata` 的 `toolCacheMiddleware`
- [x] 提供受 **Permission** 保护的 OpenAPI Skill 管理/查询接口并同步 `@workspace/api-client`
- [x] 完整交付示范场景 A：内置 `dept-audit-export` 合规 SOP Skill + 复用既有 **User** 查询与 `buildDataScopeFilter` 的只读/导出工具 + `resultMetadataSchema` 下载卡片渲染 + 联动既有 `/api/events/stream` SSE 的 `export.completed` 事件刷新完成态
- [x] 补齐零 Token 安全对抗测试：验证普通 **Role** 在 Skill 目录中不可见高权限 Skill 且强猜名称调用 `load_skill` 被拦截、提示词诱导跨 **Department** 查数经 `ltree` **Data Scope** 严格返回 0 行、工具缓存不跨用户/部门串数据，并通过 `pnpm check` 与 `pnpm openapi:check`

## Comments

- **Merged**: `050257d5`（及复审修复合并 `260b4ea3`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过；复审补齐了保留 Skill slug 校验的三语 `validationMessage`。
- **Verification**: `agent-skills.test.ts`、`agent.test.ts`、`@workspace/agent` 119 tests、`apps/admin` 391 tests、`pnpm openapi:check`、`pnpm check` 全部通过。
