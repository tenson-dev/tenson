# Spec 02: 身份认证、会话治理与登录审计

**Status:** ready-for-agent
**Depends on:** 01-foundation-and-openapi-pipeline
**Related ADRs:** ADR-0001, ADR-0003

## Problem Statement

搭建工程底座后，后台仍处于完全匿名可访问状态：没有安全的 **User** 身份认证、**Session** 生命周期管理、防暴力破解保护、登录行为追踪，也没有在服务端渲染（SSR）与客户端路由切换时阻止未登录访问的机制。若将认证逻辑直接混入前端应用或把会话状态缓存在签名 Cookie 中，会导致服务端密钥泄漏风险或账号停用/强退后存在数分钟的安全延迟窗口。

## Solution

按照认证（AuthN）与授权（AuthZ）双平面解耦原则，建设双端物理隔离的 `@workspace/auth` 包，由 Better Auth 承接用户名/密码登录、Redis 托管 **Session**、防爆破限流、人机验证（CAPTCHA）、账号封禁与管理员 **Impersonation** 底层能力；在 `apps/api` 挂载认证入口与首层认证中间件（拦截未登录与被停用 **User**）并落盘 **Login Log**；在 `apps/admin` 实现登录页、受保护布局的 SSR Cookie 透传守卫、回跳路径保留与 **Impersonation** 状态横幅。

## User Stories

1. 作为后台 **User**，我希望在 `apps/admin` 登录页输入用户名和密码完成登录，以便进入受保护的工作台。
2. 作为后台 **User**，我希望在未登录状态下访问任意受保护的后台页面时被自动重定向至登录页，并在登录成功后自动跳回原本想访问的页面，以便获得连贯的导航体验。
3. 作为后台 **User**，我希望直接刷新受保护的后台页面时，服务端渲染（SSR）阶段就能校验登录态并避免页面闪烁未授权内容，以便获得安全流畅的首屏体验。
4. 作为后台 **User**，我希望点击退出登录后当前 **Session** 立即在服务端失效并清除本地认证状态，以便在共用设备上保障账号安全。
5. 作为安全管理员，我希望后台完全关闭公开自助注册入口，仅允许后台内部创建 **User**，以便防止外部人员自行注册进入企业内部系统。
6. 作为安全管理员，我希望 **User** 账号被停用（封禁）或指定 **Session** 被吊销后，该 **User** 的下一次 API 请求在毫秒级内即返回 HTTP 401/403，以便强制踢下线与账号封禁不存在任何缓存延迟窗口。
7. 作为安全管理员，我希望无论登录成功还是密码错误、账号被封禁导致登录失败，系统都自动将来源 IP、User-Agent、用户名、登录结果与失败原因写入不可篡改的 **Login Log**，以便安全排查撞库与异常登录。
8. 作为安全管理员，我希望登录和敏感认证接口按 IP 与路由自动触发基于 Redis 的频率限制，并在生产环境接入 Cloudflare Turnstile（本地开发未配置密钥时自动跳过，且预留内网自托管 ALTCHA 切换能力），以便抵御自动化撞库攻击。
9. 作为 **Super Admin**（或后续具备授权的操作者），我希望在以 **Impersonation** 模式模拟其他普通 **User** 操作时，后台顶部常驻醒目的身份提示横幅并提供一键退出恢复原 **Session** 的按钮，以便防止在模拟态下误操作生产数据。
10. 作为安全管理员，我希望认证系统禁止客户端通过 Better Auth 公开接口自行篡改 `deptId` 等受保护业务扩展字段，以便防止越权归属到其他 **Department**。
11. 作为安全管理员，我希望客户端无法直接调用 Better Auth 内置的 `/api/auth/admin/*` 接口执行封禁、踢人或模拟登录，所有管理操作统一收口至 `apps/api` 经由自研 **Permission** 守卫代理执行，以便避免双套角色权限分裂。
12. 作为前端开发者，我希望 `@workspace/auth` 严格区分 `./server` 与 `./client` 两个子路径导出且不提供默认根导出，以便 `apps/admin` 打包产物绝对不会混入数据库连接、Redis 客户端或认证密钥，同时完整推导 **User** 扩展字段类型。

## Implementation Decisions

- **双端物理隔离包（`@workspace/auth`，遵守 ADR-0003）**：
  - 通过包 `exports` 显式暴露 `./server` 与 `./client`，不暴露默认根入口；`./client` 仅以 `import type` 方式配合 `inferAdditionalFields` 推导服务端定义的扩展字段类型。
  - `./server` 接入 Drizzle PostgreSQL 适配器与共享 ioredis `secondaryStorage`，**显式关闭 `cookieCache`** 以确保强退与封禁零延迟生效。
  - 启用 `username()`、`admin()` 与 `captcha()` 插件以及内置基于 Redis 的 `rateLimit`；关闭公开注册端点（或仅允许服务端内部创建 **User**）。
  - 在 Better Auth `user` 表扩展非客户端可写（`input: false`）的业务关联字段：`deptId`（关联后续 `sys_departments`），不新增与原生 `banned` 重复的自定义 `status` 列，账号启停统一使用原生 `banned`（`false`=正常、`true`=停用）。
- **数据库基表与 Login Log**：
  - 在 `@workspace/db` 中维护 Better Auth 标准基表（`user`、`session`、`account`、`verification`）及对应的独立 Drizzle SQL 迁移文件。
  - 新增 `sys_login_logs` 表记录每次登录尝试（`id`、`username`、`user_id` 可空、`status` 成功/失败、`fail_reason`、`ip`、`user_agent`、`created_at`）。通过 Better Auth 生命周期钩子捕获成功会话创建与登录失败响应，异步可靠落库（并记录客户端真实 IP，适配反代转发头）。
- **后端认证挂载与中间件**：
  - `apps/api` 在 `/api/auth/*` 挂载 Better Auth 处理器，同时显式拦截外部直调 `/api/auth/admin/*`（统一收口至业务路由经自定义 RBAC 守卫后在服务端进程内调用 `auth.api.*`）。
  - 编写第 1 层 `authMiddleware`：进程内调用 `auth.api.getSession` 校验请求头中的 Cookie/Session；未认证返回 `401 Unauthorized`；若 `user.banned === true` 返回 `403 Account disabled`；认证通过后将基础认证上下文（`userId`、`sessionId`、`impersonatedBy`、`deptId`）写入 Hono Context（为 Spec 03 装配 **Authorization Snapshot** 预留清晰扩展位）。
  - 暴露供后台使用的受控会话退出与退出 **Impersonation** 接口（或通过标准认证端点触发并记录日志）。
- **前端登录体验与 SSR 鉴权透传**：
  - `apps/admin` 拆分为未登录布局（`_auth`：登录页，支持用户名/密码、错误提示、可选 Turnstile 组件）与受保护后台布局（`_dashboard`）。
  - 在受保护布局的 `beforeLoad` 中实现 SSR Cookie 透传校验（服务端向 `apps/api` 转发原始请求 Cookie 获取当前 **Session**，客户端复用认证客户端/Query 状态）；未登录时重定向到登录页并保留 `redirect` 查询参数（校验为站内相对路径，防开放重定向）。
  - 受保护布局顶部监听当前 **Session** 的 `impersonatedBy` 字段：存在时渲染高对比度常驻横幅展示被模拟 **User** 身份与“结束模拟”操作。

## Testing Decisions

- **测试原则**：聚焦外部认证契约、会话生命周期安全边界与日志落盘结果，不依赖 Better Auth 内部私有数据结构。
- **测试接缝与覆盖模块**：
  - 后端集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7）：
    - 用户名/密码正确登录签发有效 Cookie 并写入成功 **Login Log**；错误密码返回 401 并写入失败 **Login Log**。
    - 公开注册尝试与外部直调 `/api/auth/admin/*` 均被拒绝；注册/更新请求中夹带 `deptId` 被忽略。
    - 封禁 **User** 或吊销指定 **Session** 后，携旧 Cookie 的下一次受保护请求立即返回 `401`/`403`（零缓存延迟）。
    - 同一 IP 连续触发登录失败超过阈值时返回 `429 Too Many Requests`。
    - 模拟登录态下请求上下文准确携带 `impersonatedBy`，退出模拟后恢复原操作者 **Session**。
  - 构建产物安全检查：校验 `apps/admin` 生产构建产物不包含 `pg`、`ioredis` 或 `@workspace/auth/server` 代码。
  - 前端路由守卫测试：验证未登录访问受保护路由跳转登录页并保留合法站内回跳路径，拒绝外部恶意 `redirect` URL。

## Out of Scope

- 不包含 **Department**、**Role**、**Permission**、**Authorization Snapshot** 与 **Data Scope**（归属 Spec 03）。
- 不包含“在线用户列表与踢人 UI 面板”（归属 Spec 06，本 Spec 仅交付底层会话治理与单点强退能力）。
- 不包含 OAuth / 企微 / 飞书 SSO、2FA / Passkey 登录方式（后续可按需基于 Better Auth 插件平滑增量接入）。
- 不包含 **Tenant** 与 `organization()` 插件（归属 Spec 10）。

## Further Notes

- 生产环境启用反向代理（Caddy）时需配置可信代理头解析，确保 **Login Log** 与限流器获取的是真实客户端 IP 而非反代容器内网地址。
- `user.deptId` 在本 Spec 中可先作为普通整型列落地，在 Spec 03 建立 `sys_departments` 表后再通过迁移补加外键约束与根部门种子初始化。
