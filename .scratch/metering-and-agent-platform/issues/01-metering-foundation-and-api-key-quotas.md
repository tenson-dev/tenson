# 01: 统一计量与实时配额底座（配额策略管理 + API Key 首批接入）

**What to build:** 建立跨业务域的统一实时硬配额守卫与异步用量账本，使管理员能够在后台按全局、**Department**、**User** 或 Agent 维度配置窗口限流与周期预算策略并查看用量统计；当携带 Bearer **API Key** 的请求到达时实时扣减配额，超限时返回标准 `429`/`402` 响应，同时通过异步队列落账并按天滚动汇总，保障热路径零阻塞。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 新增 `@workspace/metering` 服务端工作区包，补齐与根目录一致的开源元数据、生产条件导出与构建产物脚本，并同步更新架构依赖矩阵、`pnpm-workspace.yaml`（提升 `rate-limiter-flexible` 至 `catalog:` 并升级至 `11.8+`）与 Redis 命名空间注册表
- [x] 通过 Drizzle Schema 与迁移新增 `usage_quotas`、`usage_events` 与 `usage_daily_rollups` 表，严格遵守单租户优先原则（ADR-0006），`user_id` 采用 `TEXT` 外键、`dept_id` 采用 `BIGINT` 外键、费用统一以 `BIGINT` 微美元存储并由 `idempotency_key` 唯一约束防止重试重复计费
- [x] 基于 `rate-limiter-flexible` + Redis 实现零手写 Lua 的实时滑动窗口限流与周期预算守卫，超限时返回 `429 Too Many Requests`（带 `Retry-After`）或 `402 Payment Required`
- [x] 通过 BullMQ 异步队列批量落库 `usage_events`，配套 **Scheduled Job** 滚动聚合 `usage_daily_rollups`，并将队列生命周期接入既有后台运行时停机关闭编排
- [x] 率先在 Bearer **API Key** 鉴权链路接入 `api.requests` 实时配额拦截与计量入账
- [x] 提供遵循 OpenAPI 契约的配额策略 CRUD 与统计查询接口，受 **Permission** 守卫保护并在查询中强制注入五级 **Data Scope** 过滤，同步生成 `@workspace/api-client`
- [x] 在管理端交付配额策略管理与 **Department** 用量统计视图（复用既有分页表格与 ECharts 图表区块），同步维护 `zh-CN`、`en-US`、`ja-JP` 三语词条
- [x] 补齐基于 Testcontainers（Redis 7 + PostgreSQL 17）与 `vi.useFakeTimers()` 的集成测试，验证滑动窗口限流、周期封顶、并发原子性、**Data Scope** 隔离与 `pnpm check` / `pnpm openapi:check` 全量门禁通过

## Comments

- **Merged**: `7511d575`（及复审修复合并 `260b4ea3`）
- **Dual-layer Review**: `pi` 自审 + 独立双轨 `/code-review`（Standards & Spec）全部通过；复审期间补齐了三语静态 Zod `validationMessage`、滑动窗口 Token 计量与负余额故障关闭校验、`@workspace/ui/blocks/quota-meter` 区块。
- **Verification**: `@workspace/metering` 14 tests、`apps/api` integration & unit、`apps/admin` 391 tests、`pnpm openapi:check`、`pnpm check` 全部通过。
