# 01: 对象存储基础设施、预签名直传与受控下载闭环

**What to build:** 后台 **User** 能够在业务表单中通过短期预签名 PUT URL 将附件直接上传至私有对象存储（本地 RustFS、生产无缝切换阿里云 OSS / Cloudflare R2 / AWS S3）并完成元数据落盘确认，大文件流量不经由 Node.js API 中转；下载附件时必须通过后端校验 **Permission**、文件状态/有效期及归属或 **Data Scope**，换取带安全下载文件名的短期预签名 GET URL，彻底杜绝公网直链泄露敏感数据。同时在管理端沉淀基于 `@workspace/ui` `FileInput` 的通用直传上传控件并具备可交互演示入口。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 在 `pnpm-workspace.yaml` 的 `catalog:` 中登记 `@aws-sdk/client-s3` 与 `@aws-sdk/s3-request-presigner` 并在 `apps/api` 引用 `catalog:`；在 `@workspace/shared` 的 **Permission** 目录新增受控文件上传/下载权限码并确保幂等种子可同步写入
- [x] 在 `@workspace/db` 新增 `sys_files` Drizzle 表（`id BIGINT IDENTITY`、`object_key TEXT UNIQUE NOT NULL`、`original_name`、`mime_type`、`size_bytes BIGINT`、`biz_type`、`status`（待确认 / 已落盘 / 已清理）、`dept_id BIGINT NOT NULL`、`created_by TEXT NOT NULL REFERENCES "user"(id)`、`expires_at TIMESTAMPTZ`、`created_at TIMESTAMPTZ`）及必要索引，生成可重复执行的 SQL 迁移
- [x] 在 `apps/api` 封装统一 S3 对象存储服务（复用 `env.ts` 已校验的 `S3_*` 环境变量与 `S3_FORCE_PATH_STYLE`，兼容 RustFS / OSS / R2 / AWS S3），提供生成不可猜测随机对象键、签发短期预签名 PUT/GET URL（默认 5 分钟有效，GET 附带安全 `Content-Disposition` 文件名）、`HeadObject` 核验以及流式上传/删除辅助能力
- [x] 在 `apps/api` 新增对象存储路由模块（JSON 契约遵循 ADR-0002 走 `@hono/zod-openapi` 并执行 `pnpm openapi:sync`），全部经 `runtime.protect()` 施加认证、**Permission**、限流与 **Audit Log**：
  - 预签名上传接口：严格校验 MIME 白名单、文件后缀与 MIME 一致性及大小上限，拒绝非法请求（`400`），写入 `pending` 状态 `sys_files` 记录并返回短期预签名 PUT URL
  - 上传确认接口：校验记录归属后调用 `HeadObject` 核验对象存在性与真实字节大小（对象不存在或大小超限/不匹配时拒绝落盘），确认无误后标记 `ready` 并记录 **Audit Log**
  - 受控下载接口：校验 **Permission**、状态为 `ready`、未过期以及本人归属或 `buildDataScopeFilter` 行级 **Data Scope**（越权返回 `403` / `404`），签发短期预签名 GET URL，绝不暴露公网永久桶地址
- [x] 在 `apps/admin` 基于 `@workspace/ui` 既有 `FileInput` 原语封装通用受控直传上传组件（串联「申请预签名 → 浏览器直传 PUT → 后端确认落盘 → 受控下载预览」全链路，含上传进度/错误态提示，严禁原生 `<input>`），并在组件展示页或独立演示区接入，使本工单可端到端演示
- [x] 编写单元测试与后端集成测试（Testcontainers PostgreSQL 17 + Redis 7 + RustFS）：验证非法 MIME / 后缀 / 超限大小被拒绝、未真实上传时确认失败、合法直传确认后可获取短期下载 URL 并还原完整字节内容、跨 **User** / 跨 **Data Scope** 下载被拒绝，以及 **Audit Log** 留痕；确保 `pnpm check`、`pnpm openapi:check` 与受影响工作区测试通过

**Resolution note:** 已完成 `@aws-sdk/client-s3` / `@aws-sdk/s3-request-presigner` / `@aws-sdk/lib-storage` / `testcontainers` 的 `catalog:` 接入、`@workspace/shared` 文件校验与 `system:file:upload` / `system:file:download` 权限码、`@workspace/db` `sys_files` 表与 `0011_add_sys_files.sql` 迁移、`apps/api` `modules/storage` S3 客户端与 OpenAPI 路由（预签名直传、`HeadObject` 核验落盘与 **Data Scope** / 发起人受控下载）、`@workspace/api-client` 同步、`apps/admin` `ControlledFileUploader` 通用直传组件与 `/components` 演示入口，以及真实 RustFS Testcontainers 端到端集成测试。
