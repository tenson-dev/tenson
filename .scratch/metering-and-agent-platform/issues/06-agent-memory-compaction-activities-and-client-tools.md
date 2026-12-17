# 06: 跨会话持久化记忆、上下文压缩、非对话结构化活动与场景 C

**What to build:** 为 Agent 补齐服务端强隔离的跨会话持久化记忆、长对话自动上下文压缩、非对话结构化抽取/摘要活动，以及联动前端路由的同构客户端工具，并落地第三个示范场景（场景 C）：**User** 说“带我去看我常看的那个部门的异常用户”时，Agent 自动从持久化记忆中召回其常用 **Department** 偏好、通过 `.client()` 同构工具带强类型 URL Search Params 自动导航至目标列表，多轮大数据分析自动触发上下文压缩且刷新不丢历史，**User** 亦可在副驾驶顶栏「我的记忆」面板中透明查看或删除个人记忆。

**Blocked by:** 03: 权限原生 Agent 对话首条主链路与最小副驾驶抽屉

**Status:** resolved

- [x] 落地基于 `@tanstack/ai-memory/redis` 的跨会话持久化记忆中间件，服务端强制由 `AgentAuthContext` 注入 `MemoryScope`（严禁信任客户端传入），实现单 **User** 条数上限与 TTL 裁剪策略，并在 Redis 命名空间注册表中登记脱敏策略
- [x] 提供 OpenAPI 记忆查询与删除端点（`GET/DELETE /api/agents/memories`），在管理端副驾驶抽屉顶栏交付「我的记忆」管理面板（同步维护三语词条并遵守单页无冗余原则）
- [x] 落地 `withCompaction()` + `optimize()`（工具链裁剪与 `flatten`，原生保证不触碰 `needsApproval` 工具；捕获上下文溢出自动重试一次）
- [x] 交付 `@workspace/agent/activities` 文本子集：`extract`（支持单次与流式 `outputSchema` `partial/final` 强类型对象抽取）与 `summarize`（供 BullMQ / **Scheduled Job** 定时生成巡检/日志摘要），统一接入 `@workspace/metering`
- [x] 在管理端注册联动 TanStack Router 强类型 URL Search Params（遵守既有 `defineTableSearch` 规范）的 `.client()` 同构工具，完整交付示范场景 C 与流式结构化预览体验
- [x] 补齐零 Token 集成与组件测试：验证 **User** A 写入的 Redis 记忆对 **User** B 完全不可见、超出上限正确裁剪、超长对话触发压缩不丢失前端历史、客户端工具仍受 `onGuardToolCall` 拦截，并通过 `pnpm check` 与 `pnpm openapi:check`

## Comments

- **Merged**: `9bcc5b94`（及复审修复合并 `260b4ea3`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过；复审修复了表单与客户端工具恢复回合保留记忆召回（`skipSave: true`）并补充回归测试。
- **Verification**: `@workspace/agent` 119 tests、`apps/api` integration、`apps/admin` 391 tests、`pnpm check` 与 `pnpm openapi:check` 全部通过。
