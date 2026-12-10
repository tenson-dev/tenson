# 02: 环境变量收敛为 `AUTH_SECRET`（移除 `BETTER_AUTH_URL`）与敏感脱敏同步

**What to build:** 将部署与运行期认证环境变量从 Better Auth 专属命名收敛为平台自有命名——以 `AUTH_SECRET` 替换 `BETTER_AUTH_SECRET`、移除与 `APP_URL` 重复的 `BETTER_AUTH_URL` 并支持可选 `TRUSTED_ORIGINS`——同时同步共享日志与 Sentry 敏感脱敏规则，使运维配置、CI 与可观测性边界提前脱离 Better Auth 命名依赖且全仓既有测试保持全绿。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `apps/api` 按角色环境解析器（API、Worker、Seed）将 `BETTER_AUTH_SECRET` 替换为 `AUTH_SECRET`（保持至少 32 字符校验及生产环境禁止示例占位值约束），移除 `BETTER_AUTH_URL`
- [ ] 可信来源列表统一由 `APP_URL` 与可选逗号分隔的 `TRUSTED_ORIGINS`（合法 URL 校验与去重）推导并接入认证路由来源校验与当前认证启动参数
- [ ] 同步更新本地示例环境配置、生产 Compose 配置、CI 环境变量与 `apps/api` 测试夹具/优雅停机测试，不再依赖 `BETTER_AUTH_SECRET` 或 `BETTER_AUTH_URL`
- [ ] 共享日志与 Sentry 敏感字段脱敏清单将 `BETTER_AUTH_SECRET` 替换为 `AUTH_SECRET`，并补充单测验证新会话 Cookie（`sid` / `__Host-sid`）在请求头与错误上报中同样被严格脱敏
- [ ] 环境解析测试、脱敏单元测试、受影响集成测试与 `pnpm check` 全部通过
