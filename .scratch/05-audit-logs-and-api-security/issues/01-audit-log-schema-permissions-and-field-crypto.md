# 01: 落地审计表与手机号加密列迁移、日志权限目录、敏感脱敏及 AES-256-GCM 字段加解密工具

**What to build:** 在 `@workspace/shared`、`@workspace/db` 与 `apps/api/src/env.ts` 建立 Spec 05 的核心数据底座与安全原语：新建 `sys_audit_logs` 表及 `user` 加密手机号/盲索引列迁移、补充日志模块 **Permission** 目录、实现递归敏感字段脱敏器，以及支持密钥版本轮换的 AES-256-GCM 字段加解密与 HMAC-SHA256 盲索引工具并补全纯函数单测。

**Blocked by:** Spec 03 (resolved), Spec 04 (resolved)

**Status:** resolved

- [x] 在 `@workspace/shared` 新增日志管理目录与只读权限码（`log`、`log:audit:list`、`log:login:list`）及 `PERMISSION_CATALOG` 条目（复用已存在的 `system:user:impersonate` 与 `system:user:view-phone`），并封装通用递归敏感字段脱敏器 `redactSensitiveData`（遮蔽 `password`、`newPassword`、`token`、`secret`、`authorization`、`cookie`、`phone`、`phoneEncrypted` 等键）与掩码工具 `maskPhone` 及其单测
- [x] 在 `@workspace/db` 新增 `sys_audit_logs` 表（`id BIGINT IDENTITY`、`user_id`、`impersonated_by`、`session_id`、`action`、`method`、`path`、`duration_ms`、`status_code`、`payload JSONB`、`ip`、`created_at` 及查询索引），并在 `user` 表扩展可选 `phone_encrypted TEXT` 与 `phone_hash TEXT`（建普通索引 `user_phone_hash_idx`），通过 `drizzle-kit generate` 生成并人工审阅迁移 SQL
- [x] 在 `@workspace/db` 基于 `node:crypto` 实现密钥版本化字段加解密（`encryptField` / `decryptField`，格式 `v{N}:<iv>:<authTag>:<ciphertext>`，支持多版本密钥环零停机轮换）与独立派生密钥的 HMAC-SHA256 盲索引 `computeBlindIndex`，编写 Vitest 单元测试验证随机 IV、篡改密文/AuthTag 报错、旧版密文向前兼容解密与盲索引确定性
- [x] 强化 `apps/api/src/env.ts` 启动期校验：支持 `FIELD_ENCRYPTION_KEY_VERSION`、`FIELD_ENCRYPTION_LEGACY_KEYS` 与可选 `BLIND_INDEX_KEY`，并在 `NODE_ENV=production` 拒绝使用 `.env.example` 示例占位密钥

**Resolution note:** 已落地 `0008_loose_gideon.sql`（`sys_audit_logs` 表及 `user.phone_encrypted`/`user.phone_hash` 局部索引）、`log`/`log:audit:list`/`log:login:list` 权限目录、`redactSensitiveData`/`maskPhone`、AES-256-GCM 版本化密钥环加解密与 HKDF 派生密钥 HMAC-SHA256 盲索引，以及 `env.ts` 生产占位密钥拦截；Vitest 单测与 PG 17 Testcontainers 迁移集成测试全部通过。
