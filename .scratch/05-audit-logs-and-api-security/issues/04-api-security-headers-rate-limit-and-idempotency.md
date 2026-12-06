# 04: 落地 HTTP 安全响应头、Redis 分级限流与 Idempotency-Key 防重提交中间件

**What to build:** 在 `apps/api` 补齐面向生产接口的三重安全防护：全局 `secureHeaders`（兼容 Scalar `/reference`）、基于 Redis 的分级 API 限流（支持按 IP / `userId`）与基于 Redis 原子 `SET NX EX` 的 `Idempotency-Key` 防重提交中间件，并在 `apps/admin` 的 `useApiAction` 表单提交封装中集成单次提交意图幂等键。

**Blocked by:** 01-audit-log-schema-permissions-and-field-crypto

**Status:** resolved

- [x] 在 `apps/api` 全局挂载 Hono `secureHeaders` 中间件（输出 `X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy` 与严格 CSP，并为 `/reference` Scalar 接口文档放宽必要的脚本/样式 CSP 以确保文档正常加载）
- [x] 在 `apps/api` 引入基于 Redis 的分级限流中间件（按 IP / 认证 `userId` 区分常规路由与高风险写路由窗口，超限返回 `429 RATE_LIMITED` 及标准限流响应头，支持在 `AppDeps` 注入阈值以便集成测试确定性验证）
- [x] 在 `apps/api/src/middlewares/idempotency.ts` 实现基于 Redis 原子 `SET NX EX` 的防重提交中间件（按 `userId/ip + method + path + Idempotency-Key` 作用域隔离）：并发进行中重复提交返回 `409 CONFLICT`，时间窗内已完成请求校验请求体摘要一致后安全复用响应（摘要不一致返回 `409`），避免重复写库
- [x] 在 `apps/api/src/security-middleware.integration.test.ts` 用真实 Testcontainers 验证安全响应头、限流 `429` 以及携带相同 `Idempotency-Key` 并发两次创建请求仅写库一次；在 `apps/admin/src/lib/api-action.ts` 为表单写提交封装稳定 `Idempotency-Key` 生成与复用并补齐单测

**Resolution note:** 已落地全局 `secureHeaders`（API 严格 CSP + `/reference` Scalar 专用放宽 CSP）、基于 Redis Lua 原子脚本的 `general`/`mutation`/`sensitive` 分级限流（按认证 `userId` / IP 隔离，超限返回 `429 RATE_LIMITED` + 标准限流头）、基于 Redis 原子 `SET NX EX` 的 `Idempotency-Key` 防重提交中间件（并发拦截 `409`、同体安全重放 `Idempotency-Replayed: true`、异体 `409`），以及前端 `useApiAction` 按提交意图复用/轮换幂等键；Testcontainers 集成测试与前端单测全部通过。
