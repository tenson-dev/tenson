# 08: 生产部署加固、优雅停机排空、Playwright E2E 全闭环与开发期 Intent DX

**What to build:** 完成生产级交付、端到端回归门禁与开发者体验收口：确保生产反代、Docker 多阶段镜像与优雅停机排空完整支持计量与流式 Agent，通过零 Token 桩模式下的 Playwright 同源 E2E 覆盖核心闭环与开关关闭门禁，配置 TanStack Intent 与开发期框架技能指南并同步文档站，达成全仓发布门禁 100% 绿灯。

**Blocked by:** 04: 权限原生 Skills、Subagents 与场景 A（Data Scope 查数 + 异步 Export Job 卡片）, 05: 通用表单中断、高危写操作 HITL 审批、Audit Log 溯源与场景 B, 06: 跨会话持久化记忆、上下文压缩、非对话结构化活动与场景 C, 07: 双轨运行时评测器、人工赞/踩反馈与外挂观测胶水（Phoenix / Langfuse）

**Status:** resolved

- [x] 更新生产 Caddy 配置，为 `/api/agents/*/chat*`（覆盖 `POST` 对话与 `GET` 断点续流）配置 `flush_interval -1` 与 `read_timeout 300s`；核验本地 Vite 同源代理流式无缓冲积压
- [x] 更新 API 与 Admin 多阶段 Dockerfile、环境变量示例（`.env.example`、`.env.production.example`）与 `turbo.json`，将 `@tenson/metering`、`@tenson/agent` 构建产物与 `packages/agent/skills/` 运行时 SOP 完整打包进非 root 生产镜像，并验证 `pnpm prod:config` 与镜像非 root/入口检查通过
- [x] 将在途流式对话连接与新增计量/审计/评测 BullMQ 队列纳入既有 `createBackgroundRuntime` 优雅停机排空窗口（受 `SHUTDOWN_DRAIN_DELAY_MS` 与 `SHUTDOWN_TIMEOUT_MS` 管控），收到 `SIGTERM` 时平稳收尾
- [x] 在根目录 `e2e/` 新增 Playwright 同源 E2E 回归（挂载 `fakeText()` 零 Token 桩）：跑通“加载 Skill 查数导出 → 刷新页面验证 `GET /chat` 自动恢复 → 通用中断与 HITL 审批批准续跑 → **Audit Log** 页核验 `actor_type = 'agent'` 记录”完整闭环，并验证 `AI_ENABLED=false` 时入口隐藏且既有回归零受影响
- [x] 在 `apps/admin` 生产构建测试中增加产物守卫，验证零泄漏 `@tenson/agent/server`、`@tenson/metering`、`ioredis`、模型密钥或 DevTools 代码
- [x] 配置 TanStack Intent 加载官方 `@tanstack/ai*` 开发期指南，在既有的受保护 `.agents/skills/` 中补充本框架 `defineAgentTool` 与计量接入规范，并同步更新 `apps/web` 文档站与 `README`
- [x] 全仓运行 `pnpm check`、`pnpm openapi:check`、`pnpm build`、`pnpm test:build`、`pnpm test`、`pnpm --filter @tenson/web build` 与 `pnpm test:e2e` 全部绿灯

## Comments

- **Merged**: `20162c5c`（已合并至 `feat/metering-and-agent-platform`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards: 0 硬性违规 / 0 缺陷；Spec: 7/7 项全部通过）。3 项低优先级测试/守卫润色项（`bootstrap.test.ts` 并发顺序、`graceful-shutdown.test.ts` 日志竞态、`bundles.test.ts` 测试包对称性）并入最终全分支收官复审一并处理。
- **Verification**: `pnpm check`、`pnpm openapi:check`、`pnpm prod:config`、`pnpm build`、`pnpm test:build`、`pnpm test`（1,403 tests）、`pnpm --filter @tenson/web build`、`pnpm test:e2e`（75 passed + 3x AI-enabled E2E）、双非 root Docker 镜像（UID 1001）与 SSE 代理验证全部通过。
