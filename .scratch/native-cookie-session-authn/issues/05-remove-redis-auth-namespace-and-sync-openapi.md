# 05: 移除 Redis `ba:` 会话命名空间与缓存监控 `auth` 分类并同步 OpenAPI 契约

**What to build:** 在 **Session** 彻底切回 PostgreSQL 单点权威后，清理 Redis 命名空间注册表与缓存监控中的高敏 `auth`（`ba:`）会话分类，同步静态 OpenAPI 契约与 `apps/admin` 缓存监控页面，消除高敏会话键暴露面与失效的 Better Auth 缓存运维选项。

**Blocked by:** 03: 落地 `0013` 瘦身 Schema 与原生 PostgreSQL Cookie Session 认证及治理核心（卸载 Better Auth）

**Status:** ready-for-agent

- [ ] 从 `apps/api` 的 Redis 命名空间注册表移除 `auth`（前缀 `ba:`）命名空间、撤销墓碑前缀常量及对应的 Better Auth 脱敏/展示辅助函数；保留缓存监控通用的 `requireOpaqueHandle` 安全基础设施以供未来敏感命名空间复用
- [ ] 同步更新缓存监控服务、命名空间单元测试与缓存监控集成测试，确认 `auth` 不再出现在命名空间列表或校验白名单中，而 `authz`、`dict`、`config`、`rateLimit`、`idempotency`、`bull` 监控与清理能力不受影响
- [ ] 执行 `pnpm openapi:sync` 更新 OpenAPI 3.1 产物与 `@workspace/api-client` 静态类型（`CacheNamespaceId` 联合类型移除 `"auth"`），确认 `pnpm openapi:check` 零漂移
- [ ] 移除 `apps/admin` 缓存监控页面中针对 `auth` 命名空间的专属高风险清空确认文案分支，确保前端编译、类型检查与测试全绿
