# `packages/db` 数据层编码与边界规范

## 职责归属与驱动隔离

- **数据层单点真相**：本包独占 Drizzle 表定义（`src/schema/*`）、SQL 迁移（`drizzle/`）、连接池工厂与 `DbPool` 类型（`src/pool/index.ts`，由 `src/client.ts` 再导出）、五级 **Data Scope** SQL 查询构造器与批量 **Department** 范围过滤（`src/data-scope.ts`）、AES-256-GCM 字段加密与盲索引（`src/crypto.ts`、`src/searchable-field.ts`）以及 `LIKE` 通配符转义（`src/like.ts`）。
- **连接池** `src/pool/` 内部分离 TLS、超时配置、SQL 语句分析、事务计划、批量查询改写、客户端超时控制和慢查询记录。`src/client.ts` 负责 Drizzle 客户端、健康检查与事务重试。应用通过 `@tenson/db` 使用公开接口。
- **驱动与迁移** API 从本包获取连接池工厂和 `DbPool`。迁移由独立 CLI 在部署前执行，集成测试通过 `migrateDatabase` 准备数据库。

## 核心不变量

- **迁移 PR 规范（单 PR 单迁移 & 历史不可变）**：禁止修改、重命名或删除目标分支已存在的 `drizzle/*.sql`、`drizzle/meta/*_snapshot.json` 与 `meta/_journal.json` 历史条目；单个 PR 默认至多新增 **1 个**迁移脚本（由 `.github/workflows/pr-migrations.yml` 与 `tooling/check-migrations.ts` 强制校验）。分支开发期间多次运行 `pnpm db:generate` 产生的碎迁移，提交 PR 前须删除本分支新增的 SQL 与快照并还原 `_journal.json` 到目标分支状态，再执行一次 `pnpm db:generate` 重新生成单一迁移。仅在 PostgreSQL 事务边界硬约束（如普通 DDL 与 `CREATE/DROP INDEX CONCURRENTLY` 分离，或 `ALTER TYPE ... ADD VALUE` 后数据回填）时允许拆分为多个脚本，须在 PR 说明原因并由维护者添加 `allow-multiple-migrations` 标签。
- **认证表边界**：`src/schema/auth.ts` 定义 `sys_users`、`sys_sessions`、`sys_password_reset_tokens` 与 `sys_password_history`。凭证表只存储摘要，认证逻辑及 `token_hash` 与密码历史的生产读写归 `apps/api/src/modules/sessions`。
- **五级 Data Scope 默认拒绝（fail-closed）**：任何新增业务表接入行级数据隔离时，复用 `buildDataScopeFilter` / `withDataScope`（`src/data-scope.ts`）；无有效角色规则时默认拒绝全部记录，禁止手写旁路条件。批量范围校验使用 `filterDeptIdsInDataScope`，业务反提权守卫及领域错误归 API 的 `authz` 模块。
- **组织树 `ltree` 并发与防环安全**：所有 **Department** 节点新增、移动或删除操作必须在事务内获取 `DEPT_TREE_ADVISORY_LOCK_KEY` 事务级咨询锁（`pg_advisory_xact_lock`），并在移动前校验 `targetParent.path <@ dept.path` 防止成环。
- **敏感字段搜索与加密**：手机号等密文字段使用 `createEncryptedSearchableField`（`src/searchable-field.ts`）统一完成校验、规范化、AES-256-GCM 加密与 HMAC 盲索引，禁止在业务层手拼加解密逻辑。
- **偏好与译文**：`sys_users.locale` 与 `sys_users.timezone` 保持可空，`null` 表示未固定对应的账户偏好。动态 **Entity Translation** 统一存储在 `sys_translations`，实体类型、实体 ID 与 **Locale** 组成唯一键，主表保留 `zh-CN` 原文。实体和译文由 API 领域事务共同写入、删除。
- **模糊查询安全**：对外导出的 `escapeLikePattern` / `toContainsLikePattern`（`src/like.ts`）须同时转义 `\`、`%`、`_`。

## 测试归属

- `tests/unit` 验证独立计算规则，`pnpm --filter @tenson/db test:unit` 无需 Docker。
- `tests/integration` 验证真实 PostgreSQL、Redis 和迁移行为，运行 `pnpm --filter @tenson/db test:integration` 需要 Docker。
- 生产表定义和迁移入口由仓库架构测试检查，通配符的实际匹配结果由数据库测试验证。

## 完成标准

- **纯工具/计算逻辑改动**：运行对应单测（`pnpm --filter @tenson/db test:unit <path>`）与 `pnpm --filter @tenson/db typecheck`，无需启动 Docker 跑全量集成测试。
- **修改 `src/schema/*`、迁移脚本或提交前验证**：执行 `pnpm db:generate` 与 `pnpm db:check`（发 PR 前可运行 `node tooling/check-migrations.ts --base origin/develop` 自查），并用 `pnpm --filter @tenson/db test` 验证迁移和数据层行为。
