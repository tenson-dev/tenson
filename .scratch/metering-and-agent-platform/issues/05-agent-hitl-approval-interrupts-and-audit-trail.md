# 05: 通用表单中断、高危写操作 HITL 审批、Audit Log 溯源与场景 B

**What to build:** 建立高危写操作的人工在环（HITL）审批防线、通用结构化表单追问中断以及可溯源至具体审批动作的异步 **Audit Log** 闭环，并落地第二个示范场景（场景 B）：当 **User** 发出模糊处置指令（如“处理一下张三的异常用户状态”）时，Agent 先发起结构化表单中断追问处置范围，再对高危写操作暂停执行并渲染审批卡片，管理员核对或微调参数并点击批准后才真正写库，同时将带 `actor_type = 'agent'` 与 `interrupt_id` 的脱敏审计记录异步落库，支持在后台 **Audit Log** 页面完整溯源。

**Blocked by:** 03: 权限原生 Agent 对话首条主链路与最小副驾驶抽屉

**Status:** resolved

- [x] 通过 Drizzle 迁移为 `sys_audit_logs` 增量扩展 `actor_type`（默认 `'user'`，允许 `'agent'`）与可空 `interrupt_id` 字段及索引，落地经 `ctx.defer()` -> BullMQ 异步写入的审计中间件，复用既有脱敏策略并完整保留 `impersonated_by` 上下文
- [x] 落地高危写操作 `needsApproval` + `approvalSchema` + `editedArgs` 二次 Zod 校验、通用结构化表单中断（支持多中断批处理）、以及 `resume-guard`（审批人权限复核、`Idempotency-Key` 防重放、**Impersonation** 限制与 `onShouldContinue` 短路省流策略）
- [x] 在 `@workspace/ui/blocks/` 基于现有设计系统原语沉淀 `hitl-approval-card`（含参数 Diff 与可修订表单）与通用表单中断卡片，并在管理端 **Audit Log** 页面支持按 `actor_type` 与 `interrupt_id` 筛选查看与三语展示
- [x] 完整交付示范场景 B（范围追问中断 -> HITL 审批卡片核对/修订参数 -> 原生 `resume` 写库 -> **Audit Log** 溯源）
- [x] 补齐零 Token 安全集成与组件测试：验证未批准前绝不写库、非法 `editedArgs` 被 Zod 拦截、无权审批人或 **Impersonation** 会话被拒绝、重放同一 `Idempotency-Key` 仅执行一次，并通过 `pnpm check` 与 `pnpm openapi:check`

## Comments

- **Merged**: `c12c1f43`（及复审修复合并 `260b4ea3`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过；复审修复了 `hitl-approval-card` `aria-live` 保持挂载、`audit.ts` BullMQ 不可用时 PG 去重直写降级、Audit 页面 `interruptId` 输入防抖（`DataTableSearchInput`）与 `interrupt-cards.test.tsx` mock 隔离。
- **Verification**: `apps/api` integration（含去重降级与 HITL 审批场景）、`@workspace/ui` 117 tests、`apps/admin` 391 tests、`pnpm check` 与 `pnpm openapi:check` 全部通过。
