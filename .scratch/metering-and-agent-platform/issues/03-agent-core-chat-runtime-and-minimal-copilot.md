# 03: 权限原生 Agent 对话首条主链路与最小副驾驶抽屉

**What to build:** 打通端到端权限原生 Agent 对话主链路：受授权的 **User** 可通过管理端 `Cmd + K` 命令面板或入口唤起副驾驶抽屉，发起受 `onGuardToolCall` 不可绕过权限铁闸与实时配额保护的流式对话，支持多端并发锁保护、流式敏感信息脱敏、超大工具结果转存对象存储以及刷新浏览器后经原生 `GET /chat` 自动恢复上下文与活跃流；当 `AI_ENABLED=false`（默认）时，后端不挂载 Agent 路由且前端完全隐藏入口，纯 RBAC 后台体验零受影响。

**Blocked by:** 01: 统一计量与实时配额底座（配额策略管理 + API Key 首批接入）

**Status:** resolved

- [x] 新增 `@workspace/agent` 多子路径工作区包（`./server`、`./client`、`./ui`、`./testing`，并预留 `./mcp`、`./code-mode`、`./activities` 导出插槽，无根默认导出），补齐开源元数据、生产条件导出、构建脚本，同步更新架构依赖矩阵与 Redis 命名空间注册表
- [x] 通过 Drizzle Schema 与迁移新增 `agent_threads`、`agent_runs`、`agent_messages`、`agent_interrupts` 四张表（`user_id` 为 `TEXT` 外键、`dept_id` 为 `BIGINT` 外键，遵循 ADR-0006），实现完整 `@tanstack/ai-persistence` 适配器（含活跃流 Redis 索引、超大工具输出转存 RustFS/S3 与线程归属校验），并 100% 通过官方 `runPersistenceConformance()` 契约测试
- [x] 落地 `AgentRuntime` 抽象、`defineAgentTool`、`defineAgentProfile`、按 **Authorization Snapshot** / **API Key** 权限裁剪工具的 `ToolRegistry`，以及固定安全顺位中间件：`withLocks`、`meteringMiddleware`、基于原生 `onGuardToolCall` 的不可绕过权限铁闸（同时覆盖服务端与 `.client()` 工具）与跨 chunk 实时脱敏 `contentGuardMiddleware`
- [x] 在后端挂载双轨路由：原生 Hono `POST + GET /api/agents/:agentId/chat`（支持 `chatParamsFromRequest`、`reconstructChat` 断点续传与 `AbortSignal` 立即止损）与 OpenAPI 线程列表/重命名/删除端点，接入 `AI_ENABLED=false` 默认开关与按角色环境变量解析
- [x] 提供 `@workspace/agent/client` 与 `@workspace/agent/ui` 无头绑定（`createChatHook` + 强类型 Part 契约 + 开发期按需挂载 DevTools），在 `@workspace/ui/blocks/` 基于现有设计系统原语沉淀最小副驾驶抽屉与流式渲染块，并在管理端接入 `Cmd + K` 全局命令面板与三语词条
- [x] 补齐基于 `fakeText()` 零 Token 桩的集成与组件测试，验证 `onGuardToolCall` 防伪造调用、跨 **User** 恢复线程被拒、同线程并发锁串行化、流式手机号/密钥脱敏、`AI_ENABLED=false` 静默关闭、前端构建产物零服务端依赖/DevTools 泄漏，并通过 `pnpm check` 与 `pnpm openapi:check`

## Comments

- **Merged**: `36a86e6d`、`a6f8f18e`、`c5e319e4`（及复审修复合并 `260b4ea3`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过；复审修复了 `QueryErrorAlert` 复用、聊天异常 `err` 结构化日志、`packages/ui` 区块 SSR/a11y/Locale 套件、TPM Token 结算以及 `copilot.test.tsx` `test-behavior` 规范。
- **Verification**: 官方 `runPersistenceConformance()` 105/105 全通过、`@workspace/agent` 119 tests、`@workspace/ui` 117 tests、`apps/admin` 构建产物零泄漏测试、`pnpm check` 与 `pnpm openapi:check` 全部通过。
