# 07: 双轨运行时评测器、人工赞/踩反馈与外挂观测胶水（Phoenix / Langfuse）

**What to build:** 在不自建重型离线评测看板的前提下，建立生产级 Agent 质量闭环：每次对话与审批异步执行 100% 确定性规则评测并按抽样率调用 TanStack AI 原生 `decide()` 裁判评测（裁判消耗计入统一计量），**User** 可在副驾驶中对回复提交赞/踩与问题标签；配置外挂观测端点时，Trace、Token 成本、Skill 命中归因、人工反馈与运行时评测分自动桥接至单容器 **Arize Phoenix**（默认推荐）或可选 **Langfuse v6**，未配置密钥时完全静默降级为零报错 no-op。

**Blocked by:** 03: 权限原生 Agent 对话首条主链路与最小副驾驶抽屉, 05: 通用表单中断、高危写操作 HITL 审批、Audit Log 溯源与场景 B

**Status:** resolved

- [x] 落地全量异步确定性规则评测器（经 BullMQ 执行，零大模型成本），覆盖 `approval_outcome`（HITL 直接批准/改参批准/拒绝）、`runtime_guard_pass`（权限/Skill/脱敏/**Data Scope** 合规）与 `task_execution_success`（异步派发任务终态）
- [x] 落地基于 TanStack AI 原生 `decide()`（`choice`/`score`/`boolean`）的异步抽样裁判评测器，受 `AI_EVAL_SAMPLE_RATE` 控制、强制标 `skipEval: true` 防递归循环，并将裁判 Token 成本自动计入 `@workspace/metering` 的 `eval.judge` 分类
- [x] 提供 OpenAPI 人工反馈端点（`POST /api/agents/:agentId/feedback`）与副驾驶赞/踩及问题标签交互（同步维护三语词条与 `@workspace/api-client`）
- [x] 落地 OpenInference + OTel 观测胶水与 `score-bridge`：原生兼容仓库既有 `@opentelemetry/sdk-node@^0.302.0` 栈直连单容器 **Arize Phoenix**；提供可选 Langfuse v6 接入方案（启用前核验与 `0.302.x` 兼容性或采用标准 OTLP 端点直连，严禁破坏现有 API 观测链路）；未配置观测 Key 时静默降级为结构化日志 no-op
- [x] 在本地与生产 Docker Compose 中通过 `profiles: ['ai-obs']` 新增可选观测栈模板（默认单容器 Phoenix 直连现有 PG 17，生产模板遵守既有容器硬化规范，默认 `pnpm infra:up` 零额外内存占用）
- [x] 补齐零 Token 测试：验证规则评测与 `decide()` 桩评测正常异步触发、防递归与计费入账、反馈提交与 `score-bridge` 无配置静默降级，并通过 `pnpm check`、`pnpm openapi:check` 与 `pnpm prod:config`

## Comments

- **Merged**: `a4c27ae4` + 复审修复 `4d06eede`（已合并至 `feat/metering-and-agent-platform`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过；复审修复了失败/中止回滚时误发 `approval_outcome`、独立 Worker 角色隔离 `PHOENIX_*`/`LANGFUSE_*` 凭据与导出器、反馈切换赞/踩自动清空负向标签、观测端点 URL 收敛校验、`AbortSignal` 清理与 `composeMiddleware` 参数对象化。
- **Verification**: 791+ 单元测试与集成测试、`pnpm openapi:check`、`pnpm check`、`pnpm prod:config`、`pnpm --filter admin build && test:build` 全部通过。
