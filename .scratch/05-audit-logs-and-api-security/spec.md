# Spec 05: 操作审计日志、高敏字段加密与接口安全防线

**Status:** ready-for-agent
**Depends on:** 03-org-tree-and-rbac-datascope, 04-system-dictionaries-configs-notices
**Related ADRs:** ADR-0001, ADR-0003, ADR-0004

## Problem Statement

随着用户、角色、部门、字典、参数与公告等写操作全部上线，企业级中后台必须回答三个核心安全与合规问题：第一，谁在什么时候以什么身份（含管理员 **Impersonation** 代操作）改了什么数据，改前改后有何差异；第二，用户手机号等个人高敏信息落盘后一旦发生备份泄漏如何避免明文暴露，且加密后如何依然支持按手机号检索；第三，后台写接口如何防范安全响应头缺失、接口滥用刷流量以及弱网双击导致的重复提交写库。

## Solution

全面补齐中后台应用安全与合规审计防线：建立双层 **Audit Log** 体系（通用写审计中间件 + 核心实体脱敏 `before/after` Diff 快照），提供操作日志与 **Login Log** 的统一检索与详情 Diff 抽屉，并开放受权 **Impersonation** 操作入口；在 `@workspace/db` 封装带密钥版本前缀的 AES-256-GCM 字段加解密与 HMAC-SHA256 盲索引工具，为 **User** 手机号实现落盘加密、精确检索与按权明文查看；在 `apps/api` 补齐 HTTP 安全头、基于 Redis 的细粒度限流与基于 `Idempotency-Key` 的防重提交中间件。

## User Stories

1. 作为安全审计员，我希望系统中任意状态变更写操作（增、删、改、授权、启停、重置密码等）都自动留痕至不可篡改的 **Audit Log**，记录操作者 **User**、可选 **Impersonation** 操作者、**Session** ID、动作编码、HTTP 方法与路径、状态码、耗时与来源 IP，以便完整追溯每一次变更。
2. 作为安全审计员，我希望查看 **User**、**Role**、**Department** 与 **System Config** 等核心实体的 **Audit Log** 详情时，能通过 Diff 抽屉直观对比变更前（`before`）与变更后（`after`）的字段差异，以便快速定位误操作。
3. 作为安全审计员，我希望无论请求体还是 `before/after` Diff 快照，在写入 **Audit Log** 前都自动脱敏密码、密钥、令牌、凭证与明文手机号等敏感字段，以便审计表本身不会成为敏感数据泄漏源。
4. 作为安全审计员，我希望在后台“日志管理”下分别按时间范围、操作人、动作编码、状态结果检索 **Audit Log** 与 **Login Log**，并按 URL Search Params 保持筛选状态，以便高效开展安全稽核。
5. 作为 **Super Admin**（或持有专用模拟登录 **Permission** 的管理员），我希望在用户列表对非 **Super Admin** 账号发起 **Impersonation**，并在模拟期间产生的所有 **Audit Log** 中自动记录我的真实操作者 ID（`impersonated_by`），以便协助排障的同时满足零抵赖审计要求。
6. 作为合规负责人，我希望 **User** 的手机号字段在存入数据库前通过带密钥版本前缀的 AES-256-GCM 加密落盘，且未来轮换加密密钥时旧版本密文仍能平滑解密，以便满足数据加密合规与密钥轮换要求。
7. 作为系统管理员，我希望虽然手机号已加密落盘，但依然可以在用户管理列表通过输入完整手机号精确检索目标 **User**，列表与详情默认掩码显示（如 `138****8888`），仅当持有显式解密查看 **Permission** 时才可点击查看明文（且该查看动作本身记录 **Audit Log**），以便兼顾易用性与最小权限原则。
8. 作为后台 **User**，当我在弱网环境下连点保存按钮或在并发窗口内重复提交同一表单时，携带相同 `Idempotency-Key` 的并发请求仅执行一次写库并返回一致结果（或冲突提示），以便避免重复创建记录或重复扣减操作。
9. 作为安全管理员，我希望所有 API 响应自动附带安全 HTTP 头（防点击劫持、防 MIME 嗅探、CSP/Referrer 策略等），且高风险写接口支持基于 Redis 的滑动/固定窗口限流，以便抵御常见 Web 攻击与接口洪峰。

## Implementation Decisions

- **双层 Audit Log 模型与脱敏（`@workspace/db` & `apps/api`）**：
  - 建表 `sys_audit_logs`（`id BIGINT IDENTITY`、`user_id TEXT REFERENCES "user"(id)`、`impersonated_by TEXT REFERENCES "user"(id)`、`session_id TEXT`、`action TEXT NOT NULL`、`method TEXT NOT NULL`、`path TEXT NOT NULL`、`duration_ms INT NOT NULL`、`status_code INT NOT NULL`、`payload JSONB`、`ip INET`、`created_at TIMESTAMPTZ`），为 `created_at`、`user_id`、`action` 建立查询索引。
  - 在 `apps/api` 编写统一脱敏工具（递归遮蔽 `password`、`newPassword`、`token`、`secret`、`authorization`、`cookie`、`phone` 等敏感键）与异步 `auditLog(action)` 中间件：自动记录脱敏请求参数、耗时与状态码；对于核心实体（**User**、**Role**、**Department**、**System Config**）变更，由 `service` 层把脱敏后的 `{ before, after }` 注入审计上下文一并落盘，且审计写入失败不得中断主业务响应（但必须记录高优先级错误日志）。
  - 补齐 `apps/api` 的受控 **Impersonation** 发起接口（校验专用 **Permission** + 禁止模拟 **Super Admin** + 校验 **Data Scope**）与 `apps/admin` 用户列表操作按钮，联动 Spec 02 已建成的顶部常驻模拟横幅与一键退出。
- **高敏字段 AES-256-GCM 加密与盲索引（`@workspace/db`）**：
  - 基于 Node 原生 `node:crypto` 封装 `encryptField` / `decryptField` 与 `computeBlindIndex`：密文格式带密钥版本前缀（如 `v1:<iv>:<authTag>:<ciphertext>`），支持配置多版本密钥环（当前加密密钥 + 历史只读解密密钥）实现无停机密钥轮换；盲索引采用服务端独立密钥派生的 HMAC-SHA256。
  - 在 `user` 表扩展可选 `phone_encrypted TEXT` 与 `phone_hash TEXT`（建普通索引）列，保持 `username` 与 `email` 明文以兼容 Better Auth 原生登录查询。
  - 接口默认仅返回掩码手机号（如 `138****8888`）；单独提供受专用 **Permission** 保护的明文查看接口并强制挂载 `auditLog`，所有明文查看行为均留痕。
- **接口安全中间件（`apps/api`）**：
  - 全局挂载 Hono `secureHeaders` 中间件（针对 Scalar 在线文档路径放宽必要的脚本/样式 CSP 策略以保证文档正常渲染）。
  - 引入基于 Redis 的 `hono-rate-limiter`（支持按 IP / `userId` 分级配置默认与高危路由限流策略）。
  - 编写基于 Redis 原子 `SET NX EX` 的防重提交中间件（替代若依 `@RepeatSubmit`）：对带 `Idempotency-Key` 头的写请求在并发窗口内拦截重复执行；同一请求进行中返回 `409 Conflict`，已完成在窗口内复用响应或拒绝重复写库；`apps/admin` 表单提交封装自动为单次提交意图生成稳定 `Idempotency-Key`。
- **后台日志管理页面（`apps/admin`）**：
  - 新增“操作日志”与“登录日志”两个只读审计页面，接入通用 `DataTable` 与 URL Search Params 筛选，操作日志支持点击打开侧边抽屉高亮展示请求上下文、`impersonated_by` 标识及 `before / after` 字段 Diff。

## Testing Decisions

- **测试原则**：通过单元测试锁死加解密与脱敏纯逻辑，通过真实 HTTP 请求与 Testcontainers（PostgreSQL 17 + Redis 7）验证端到端审计落盘、盲索引检索、并发幂等与安全头行为。
- **测试接缝与覆盖模块**：
  - 纯函数单元测试（Vitest）：验证 AES-256-GCM 加密随机 IV、篡改密文/AuthTag 报错、密钥版本轮换向前解密兼容、HMAC 盲索引确定性，以及嵌套对象/数组敏感字段递归脱敏。
  - 后端集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7）：
    - 写操作自动生成 **Audit Log**；核心实体修改准确记录脱敏后的 `before`/`after` Diff，明文密码与密钥绝不落库。
    - 模拟登录态下执行写操作，**Audit Log** 准确写入 `user_id`（被模拟者）与 `impersonated_by`（真实管理员）；尝试模拟 **Super Admin** 返回 `403`。
    - 新增/更新带手机号的 **User** 后，数据库原始列无明文手机号；通过完整手机号可精确搜索到该用户；列表响应仅含掩码，无明文权限调用查看接口返回 `403`，有权调用返回明文并写入审计日志。
    - 携带相同 `Idempotency-Key` 并发发起两次创建请求，后端仅执行一次写库。
    - 响应包含预期安全头；超限请求返回 `429`。

## Out of Scope

- 不包含审计日志定期冷归档或分区裁剪（后续按数据体量通过 Spec 07 定时任务扩展）。
- 不包含实时推送日志告警（归属 Spec 06 / 09）。
- 不包含除 `phone` 之外其他尚未存在的业务表字段加密（但加解密与盲索引工具以通用形式导出供未来业务表直接复用）。

## Further Notes

- `FIELD_ENCRYPTION_KEY` 与盲索引密钥必须纳入启动期 Zod 强校验（严格检查长度与十六进制格式），生产环境严禁回退至示例默认值。
- 所有写操作路由在代码审查与后续 Plop 生成模板中默认挂载 `auditLog`，防止遗漏审计。
