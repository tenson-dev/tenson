# `packages/db` 数据层编码与边界规范

## 职责归属与驱动隔离

- **数据层单点真相**：本包独占 Drizzle 表定义（`src/schema/*`）、SQL 迁移（`drizzle/`）、连接池工厂与 `DbPool` 类型（`src/client.ts`）、五级 **Data Scope** SQL 查询构造器与批量 **Department** 范围过滤（`src/data-scope.ts`）、AES-256-GCM 字段加密与盲索引（`src/crypto.ts`、`src/searchable-field.ts`）以及 `LIKE` 通配符转义（`src/like.ts`）。
- **驱动依赖隔离**：生产数据库驱动与迁移工具（`pg`、`drizzle-kit`）仅在本包声明，统一经 `src/index.ts` 暴露连接池工厂与类型供 `apps/api` 消费，禁止让 `apps/api` 直接声明 `pg`；`testcontainers` / `@testcontainers/*` 属于测试期 `devDependencies`，由各集成测试工作区通过 `catalog:` 按需声明。

## 核心不变量

- **认证表边界**：`src/schema/auth.ts` 定义 `sys_users`、`sys_sessions` 与 `sys_password_reset_tokens`。两张凭证表存储摘要，认证逻辑及 `token_hash` 的生产读写归 `apps/api/src/modules/sessions`。
- **五级 Data Scope 默认拒绝（fail-closed）**：任何新增业务表接入行级数据隔离时，复用 `buildDataScopeFilter` / `withDataScope`（`src/data-scope.ts`）；无有效角色规则时默认拒绝全部记录，禁止手写旁路条件。批量范围校验使用 `filterDeptIdsInDataScope`，业务反提权守卫及领域错误归 API 的 `authz` 模块。
- **组织树 `ltree` 并发与防环安全**：所有 **Department** 节点新增、移动或删除操作必须在事务内获取 `DEPT_TREE_ADVISORY_LOCK_KEY` 事务级咨询锁（`pg_advisory_xact_lock`），并在移动前校验 `targetParent.path <@ dept.path` 防止成环。
- **敏感字段搜索与加密**：手机号等密文字段使用 `createEncryptedSearchableField`（`src/searchable-field.ts`）统一完成校验、规范化、AES-256-GCM 加密与 HMAC 盲索引，禁止在业务层手拼加解密逻辑。
- **偏好与译文**：`sys_users.locale` 与 `sys_users.timezone` 保持可空，`null` 表示未固定对应的账户偏好。动态 **Entity Translation** 统一存储在 `sys_translations`，实体类型、实体 ID 与 **Locale** 组成唯一键，主表保留 `zh-CN` 原文。实体和译文由 API 领域事务共同写入、删除。
- **模糊查询安全**：对外导出的 `escapeLikePattern` / `toContainsLikePattern`（`src/like.ts`）须同时转义 `\`、`%`、`_`。

## 测试归属

- `tests/unit` 验证独立计算规则，`pnpm --filter @workspace/db test:unit` 无需 Docker。
- `tests/integration` 验证真实 PostgreSQL、Redis 和迁移行为，运行 `pnpm --filter @workspace/db test:integration` 需要 Docker。
- 跨包迁移测试通过 `@workspace/db/testing` 使用 `tests/support` 中的辅助能力，生产入口不导出测试代码。

## 完成标准

- `./node_modules/.bin/oxlint --type-aware packages/db/src packages/db/tests` 零警告零错误，且 `./node_modules/.bin/tsc -p packages/db/tsconfig.json --noEmit` 通过。
- 若修改了 `src/schema/*`，已通过 `pnpm db:generate` 生成对应迁移文件并验证可重复执行。
- `pnpm --filter @workspace/db test` 运行两组测试并全部通过。
