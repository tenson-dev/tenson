# Spec: 统一 Auth 边界至 Hono OpenAPI 并收口 `@workspace/auth`（Unified Hono Auth Boundary）

**Status:** ready-for-agent
**Depends on:** 02-auth-and-session-governance, 05-audit-logs-and-api-security, 09-observability-scaffolding-and-delivery, fumadocs-web-docs-site
**Related ADRs:** ADR-0001, ADR-0002, ADR-0003, ADR-0007

## Problem Statement

当前平台的认证边界处于“半原生暴露、半业务包装”的撕裂状态，带来了不必要的安全暴露面、双套基础设施与工程维护负担：

1. **HTTP 入口依赖黑名单打补丁，而非单一受控网关**：`apps/api` 将 Better Auth 整棵路由树通配挂载在 `/api/auth/*` 下，只能靠分散在 Hono 中间件、Better Auth Hook 与禁用路径表中的黑名单去拦截管理端与敏感原生接口。一旦 Better Auth 升级新增路由或后续引入自助安全能力（改密、找回密码、设备管理），黑名单极易出现漏封或内部自代理冲突。
2. **双套客户端、双套错误模型与双套限流并存**：整个 `apps/admin` 仅在登录与退出两个动作上调用 Better Auth 前端客户端，却为此长期维护两套 HTTP 客户端（Better Auth 客户端与 OpenAPI 静态客户端）、两套错误结构映射、两套基于 Redis 的限流体系（Better Auth 内置限流与 Hono 统一限流），并迫使独立认证包引入 `react` 运行时依赖。
3. **无跨应用复用的独立包增加了构建与镜像负担**：`packages/auth` 拆分 `./server` 与 `./client` 的唯一结构性原因是供 `apps/admin` 推导前端客户端类型；服务端实现全仓仅被 `apps/api` 消费，却导致工作区多出一层打包配置，甚至使 `apps/admin` 的生产容器镜像也必须构建并携带该包的产物与依赖。
4. **认证与业务扩展摩擦加剧**：由于 CAPTCHA 插件与登录日志钩子深度绑定在 Better Auth HTTP Handler 上，后续任何希望走 OpenAPI 契约、统一限流、**Audit Log** 或 **Impersonation** 守卫的认证流程，都不得不在“直接暴露原生端点”和“进程内伪造请求自代理给 Better Auth”之间做别扭的妥协。

## Solution

将 Better Auth 彻底收口为 `apps/api` 内部的纯服务端 AuthN 引擎，不再对外通配挂载 `/api/auth/*`；由 Hono OpenAPI 成为浏览器与外部客户端的唯一 HTTP 认证与业务网关，并移除独立包 `packages/auth`：

1. **单一 OpenAPI 认证网关**：移除 `/api/auth/*` 通配挂载及所有黑名单拦截，在 `apps/api` 中以 OpenAPI 3.1 显式暴露 `POST /api/auth/sign-in` 与 `POST /api/auth/sign-out`（保留既有 `GET /api/auth-config` 与 `GET /api/me`），服务端通过内部会话治理层调用 Better Auth 原语并透传 `HttpOnly` `Set-Cookie`，全量认证与业务接口统一进入 `@workspace/api-client` 静态契约。
2. **撤销独立包 `packages/auth` 并入 `apps/api`**：移除 `@workspace/auth` 工作区及其前端客户端与 `react` 依赖，将 Better Auth 服务端工厂与可信代理 IP 解析工具并入 `apps/api` 内部模块；`apps/admin` 彻底脱离 `better-auth` 依赖，生产镜像与边界守卫显著收紧。
3. **基础设施统一收口至 Hono**：将 Cloudflare Turnstile 人机验证（含 ALTCHA 预留槽位）抽离为独立的 Hono 中间件，将登录限流收口至 Hono 既有的 Redis 分层限流体系并关闭 Better Auth 内置限流，统一错误响应模型（`DomainError` + `requestId`）与 **Login Log** 记录。
4. **保持既有零窗口会话安全不退化**：完整保留 Better Auth 基于 Redis 二级存储（禁用 Cookie 缓存）的零窗口 **Session** 吊销、即时封禁、**Impersonation** 治理与 **Authorization Snapshot** 隔离，并同步修订 ADR-0003、部署镜像与文档站。

## User Stories

1. 作为后台 **User**，我希望在登录页输入 `username` 与密码后通过统一 OpenAPI 登录接口完成身份认证，以便继续使用相同的 `HttpOnly` Cookie 会话进入受保护的工作台。
2. 作为后台 **User**，我希望在登录失败（用户名或密码错误、**User** 已被停用、人机验证失败或触发频率限制）时看到清晰一致的错误提示，且界面体验与改造前保持一致或更明确。
3. 作为后台 **User**，我希望在点击退出登录后由统一 OpenAPI 退出接口立即吊销当前 **Session** 并清除浏览器 Cookie，以便在公共设备上安全离席。
4. 作为后台 **User**，我希望在当前 **Session** 已经过期或被管理员强退后再次点击退出登录时，退出接口能够幂等成功并清理本地状态，以便不会卡死在错误页无法回到登录页。
5. 作为安全管理员，我希望外部 HTTP 客户端无法访问任何未显式挂载的 Better Auth 原生路径（如 `/api/auth/admin/*`、`/api/auth/sign-in/username`、`/api/auth/sign-in/email`、`/api/auth/sign-up/email`、`/api/auth/update-user`、`/api/auth/change-password`、`/api/auth/list-sessions`、`/api/auth/revoke-session`、`/api/auth/get-session`、`/api/auth/is-username-available`），且所有此类探测请求均自然返回 `404 NOT_FOUND`，以便从根本上消除黑名单漏封与升级漂移风险。
6. 作为安全管理员，我希望登录接口强制执行统一的跨站来源（Origin / CSRF）校验，且退出登录接口校验请求来源以防跨站强制登出攻击，以便在移除 Better Auth HTTP 层后不削弱浏览器端会话防护。
7. 作为安全管理员，我希望无论登录成功还是因密码错误、**User** 被停用或人机验证未通过导致失败，系统都能将经可信代理提取的真实客户端 IP、User-Agent、输入的 `username`、命中的 `userId` 与失败原因准确写入不可篡改的 **Login Log**，以便安全审计与溯源。
8. 作为安全管理员，我希望登录接口受 Hono 统一的基于 Redis 的按 IP 频率限制保护，超限时返回标准 `429 RATE_LIMITED` 响应与 `RateLimit-*` / `Retry-After` 响应头，且单个恶意 IP 触发限流不会影响其他正常 IP 的 **User** 登录。
9. 作为安全管理员，我希望当系统启用 Cloudflare Turnstile 时，登录接口由 Hono 独立人机验证中间件在认证前强制校验一次性验证令牌（缺失或校验失败均返回统一 `400` 错误并阻止密码校验），而在未配置密钥的本地环境自动跳过；若误配保留的 ALTCHA 提供商则启动期快速失败，以便沿用既有部署与内网演进策略。
10. 作为安全管理员，我希望 **User** 被管理员停用、指定 **Session** 被强退或全部 **Session** 被吊销后，既有 Redis 二级存储零缓存窗口失效机制保持完全有效，下一次 API 请求立即返回 `401`/`403`。
11. 作为 **Super Admin** 或具备授权的操作者，我希望发起与结束 **Impersonation**、操作人被停用时立即中断模拟会话等既有治理能力在架构收口后行为完全不变。
12. 作为前端开发者，我希望 `apps/admin` 只依赖唯一静态强类型客户端 `@workspace/api-client` 完成包括登录、退出在内的全部前后端交互，不再维护单独的认证客户端与双套错误处理逻辑。
13. 作为前端开发者，我希望登录与退出接口完整声明在 OpenAPI 3.1 文档与 Scalar 参考页中，且 `pnpm openapi:check` 能自动校验前后端契约零漂移。
14. 作为平台架构师，我希望 `apps/admin` 源码与编译产物中彻底不存在任何 `@workspace/auth` 或 `better-auth` 依赖与符号，并由自动化架构守卫测试长期强制验证，以便在编译与打包边界彻底杜绝认证引擎泄漏。
15. 作为平台架构师，我希望 `packages/auth` 独立包被移除后，Better Auth 服务端引擎与代理 IP 解析工具收归 `apps/api` 内部管理，消除多余的跨包构建步骤与无用的 `react` 依赖。
16. 作为平台运维与发布工程师，我希望 `apps/admin` 与 `apps/api` 的生产 Docker 镜像构建流程随之精简（`apps/admin` 镜像不再构建或拷贝任何认证包产物），且所有既有环境变量（密钥、Turnstile、可信代理 CIDR、限流参数）保持向后兼容，以便平滑升级零配置迁移。
17. 作为查阅文档的开发者，我希望 ADR-0003、仓库架构边界规范以及 `apps/web` 文档站中的架构说明、认证章节、部署指南与交互拓扑图同步更新，以便文档与真实代码拓扑完全一致。

## Implementation Decisions

- **显式 ADR 冲突声明与修订**：

  > _与 ADR-0003（Dual-plane AuthN and AuthZ）冲突，但值得重新讨论，原因是 ADR-0003 原定将 Better Auth 拆分为独立包 `@workspace/auth` 的 `./server` 与 `./client` 双出口并挂载原生登录路由，但随着全站 OpenAPI 契约（ADR-0002）、自定义 RBAC/Data Scope、脱敏审计与分层限流的落地，`./client` 仅服务于登录与退出两个端点，却引入了双客户端、双限流与三处黑名单。将 Better Auth 彻底收口为 `apps/api` 内部服务端引擎、全量 HTTP 经 Hono OpenAPI 暴露，更符合 ADR-0001 与 ADR-0002 的核心精神。_
  - 本次需同步修订 ADR-0003（明确保留“Better Auth 负责 AuthN 原语 + 自定义 RBAC 负责 AuthZ + Redis 二级存储零窗口吊销”的主决策，同时将包边界与 HTTP 入口边界更新为“Better Auth 收归 `apps/api` 内部，不暴露 `/api/auth/*` 通配入口，不拆分前端认证客户端”），并同步更新架构边界文档与文档站内容。

- **单一 HTTP 认证网关（OpenAPI 3.1 契约）**：
  - 在 `apps/api` 中彻底移除 `/api/auth/*` 的通配挂载（`auth.handler`）及全部外部路径黑名单拦截中间件与 Better Auth 内部路径屏蔽钩子。
  - 新增认证 OpenAPI 路由模块，挂接以下显式端点并纳入统一 OpenAPI 3.1 契约与 `@workspace/api-client` 生成：
    - **`POST /api/auth/sign-in`**：接收严格校验的 `{ username, password }` JSON 请求体（对 `username` 去首尾空白，拒绝额外未知字段）与可选请求头 `x-captcha-response`。中间件按顺序执行：可信来源/CSRF 校验 → 按客户端 IP 计数的认证限流 → 可选 Hono CAPTCHA 校验；通过后经由会话治理服务在进程内调用 Better Auth 用户名登录原语，透传其返回的 `Set-Cookie` 响应头，并返回标准化会话响应 DTO（与 `CurrentSessionDto` 字段对齐或包含核心身份字段）；登录失败时将 Better Auth 错误映射为统一 `DomainError`（凭证错误返回 `401 UNAUTHORIZED`，停用 **User** 返回 `403 FORBIDDEN`，均携带 `requestId`）。
    - **`POST /api/auth/sign-out`**：中间件执行可信来源/CSRF 校验与公开通用限流；经由会话治理服务在进程内调用 Better Auth 登出原语并透传清除 Cookie 的 `Set-Cookie` 响应头，返回 `{ signedOut: true }`。当请求未携带有效 **Session** Cookie 或会话已提前被强退时，接口仍安全返回 `200` 并下发清理 Cookie 头，避免前端退出卡死。
  - 保留既有 `GET /api/auth-config`（公开非敏感认证 UI 配置，受公开限流保护）与 `GET /api/me`（受 `runtime.protect()` 保护的当前 **User**、**Session** 与 **Authorization Snapshot**）。
  - 未来若引入需要浏览器重定向回调的协议（如企业 OAuth2 / OIDC SSO），须以显式白名单单路径接入，绝不恢复 `/api/auth/*` 通配挂载。

- **登录审计（Login Log）与反伪造闭环**：
  - 成功与失败的 **Login Log** 记录继续保证不可篡改落库：登录成功记录真实 `username`、`userId`、客户端 IP 与 User-Agent；登录失败（含密码错误、用户不存在、**User** 被停用以及 CAPTCHA 验证失败）记录提交的 `username`、按 `username` 精确匹配出的可选 `userId`、真实客户端 IP、User-Agent 与结构化失败原因。
  - 由于登录入口仅接受 `username`，从根源上消除跨字段（email/username）伪造风险；同时保留“**Impersonation** 创建会话不写入普通登录日志”的既有规则。

- **收回 `packages/auth` 并入 `apps/api`**：
  - 删除整个 `packages/auth` 工作区（包括其 `./server` 与 `./client` 出口、`react` 运行时依赖、独立构建脚本及测试配置）。
  - 将 Better Auth 服务端配置工厂、Redis 二级存储适配器（保持 `ba:` 命名空间与既有限流/缓存约定兼容）、密码哈希工具函数迁入 `apps/api` 内部会话/认证基础模块，继续保持“仅 `sessions` 模块可访问 `schema.session.token` 与调用 `auth.api.*`”的模块边界。
  - 将可信代理 CIDR 校验与客户端 IP 提取工具迁入 `apps/api` 的通用 HTTP 基础模块，供请求上下文中间件、环境校验与登录日志共用。
  - 清理工作区与 `pnpm-workspace.yaml` catalog 中的冗余依赖声明（如仅剩 `apps/api` 使用的依赖遵循共享才进 catalog 的依赖卫生原则），确保 `pnpm-lock.yaml` 同步无漂移。

- **CAPTCHA 与限流基础设施统一收口至 Hono**：
  - **独立 Hono CAPTCHA 中间件**：从 Better Auth 中移除 `captcha()` 插件，改为 `apps/api` 独立的 Hono 中间件。支持 Cloudflare Turnstile（从 `x-captcha-response` 读取令牌，向默认或测试覆写的 `siteVerifyURLOverride` 发起带超时的服务端校验，透传客户端 IP 与 `AbortSignal`，缺失/无效/远端拒绝均抛出统一 `400 BAD_REQUEST` `DomainError`）；未配置密钥时透传放行；配置保留的 `altcha` 提供商时继续在应用初始化阶段快速失败（fail-fast）。该中间件可直接复用于未来的忘记密码等公开入口。
  - **统一 Hono 限流**：关闭 Better Auth 内置 `rateLimit`（避免同一次登录触发两套独立计数器与不同错误格式），在 Hono 的 `rate-limiter-flexible` 工厂中新增按客户端 IP 隔离的认证登录限流档位（沿用既有默认窗口与阈值，如每 60 秒 10 次/IP，并继续受既有环境变量与测试配置控制），返回统一的 `429 RATE_LIMITED` 与标准 `RateLimit-*`、`Retry-After` 响应头。
  - **跨站来源防护（CSRF / Origin）**：为依赖 Cookie 的认证写端点（`POST /api/auth/sign-in`、`POST /api/auth/sign-out`）启用基于服务端配置可信源列表（`trustedOrigins` / `APP_URL`）的来源校验，拦截非法跨站表单或跨站脚本发起的登录/登出请求，同时兼容无 `Origin` 头的服务端/CLI 测试调用或在同源代理场景下严格校验 `Origin` / `Sec-Fetch-Site`。

- **前端（`apps/admin`）与部署/文档同步收口**：
  - 移除 `apps/admin` 中对 `@workspace/auth` 的依赖与 Better Auth 客户端封装，登录页与仪表盘退出动作统一改用 `@workspace/api-client` 调用 `POST /api/auth/sign-in` 与 `POST /api/auth/sign-out`，直接消费统一的 `ApiError` 错误消息与状态码，移除 Better Auth 专属错误码兼容分支。
  - 升级架构边界守卫：禁止 `apps/admin` 的包清单、源码与编译产物出现任何 `@workspace/auth` 或 `better-auth`（含子路径），并断言 `packages/auth` 已不存在。
  - 更新生产容器构建文件：`apps/api` 镜像移除独立构建/拷贝 `packages/auth` 步骤，`apps/admin` 镜像彻底剥离任何认证包构建与运行时文件。
  - 更新 `apps/web` 文档站（架构、认证与会话、部署指南及交互拓扑图）和仓库 `AGENTS.md` / 架构边界规范，并执行 `pnpm openapi:sync` 与全仓门禁校验。

## Testing Decisions

- **测试原则**：只测试系统对外可观察的行为边界（HTTP 状态码、OpenAPI 响应契约、Cookie 签发与清理、PostgreSQL 与 Redis 最终状态、**Login Log** 落库内容、真实浏览器交互与静态打包边界），不测试内部私有辅助函数或模块实现细节。
- **后端主测试接缝（复用 `ApiTestHarness`）**：
  - 在 `apps/api` 中继续以 `ApiTestHarness`（真实 PostgreSQL 17 + Redis 7 Testcontainers + 完整 Hono `app.request()`）作为唯一后端集成测试接缝，仅将 Harness 内部的 `signIn()` 辅助方法切换至 `POST /api/auth/sign-in`，并透传 Hono 侧 `captcha` 与认证限流配置。
  - 重点覆盖：
    - `POST /api/auth/sign-in` 成功签发 `HttpOnly` Cookie、Redis 二级存储写入、访问 `GET /api/me` 成功、成功与失败 **Login Log** 落库，以及统一 `DomainError` 错误响应（密码错误 `401`、被停用 **User** `403`、非法多余字段 `400`）。
    - `POST /api/auth/sign-out` 立即吊销当前 **Session**（再次访问 `GET /api/me` 返回 `401`）并下发清理 Cookie；无会话或会话已失效时幂等返回 `200`。
    - 未挂载的 Better Auth 原生路径安全边界回归（`/api/auth/admin/*` 及大小写/斜杠变体、`/api/auth/sign-in/username`、`/api/auth/sign-in/email`、`/api/auth/sign-up/email`、`/api/auth/update-user`、`/api/auth/change-password`、`/api/auth/list-sessions`、`/api/auth/revoke-session`、`/api/auth/get-session`、`/api/auth/is-username-available` 全部返回 `404 NOT_FOUND`）。
    - Hono CAPTCHA 中间件验证（复用本地 `http.createServer` mock Turnstile 验证端点，覆盖缺失令牌、无效令牌、合法令牌通过及保留 ALTCHA 启动期 fail-fast）。
    - Hono 统一按 IP 登录限流（验证同一 IP 达到阈值返回 `429 RATE_LIMITED` 与标准限流响应头，同时另一 IP 不受影响）。
    - 既有会话治理回归零退化（管理员封禁立即失效、单条/全部 **Session** 强退、**Impersonation** 发起/退出/目标封禁逃生与操作人封禁即时阻断）。
- **静态架构边界与契约门禁接缝（复用既有守卫与构建检查）**：
  - `apps/admin` 架构边界测试：断言 `apps/admin` 及其构建产物彻底不包含任何 `@workspace/auth` 或 `better-auth`，且 `packages/auth` 已移除；保留既有 `GLOSSARY.md` 术语守卫与依赖卫生守卫。
  - `pnpm openapi:check` 与 `pnpm check`：确保 OpenAPI 3.1 产物与 `@workspace/api-client` 零漂移，全仓类型检查、Lint 与单测通过。
  - `apps/web` 站点测试与构建：验证文档与交互拓扑图同步移除 `@workspace/auth` 且静态构建无警告通过。
- **端到端浏览器接缝（复用 Playwright E2E）**：
  - 更新 E2E 测试夹具的登录入口至 `POST /api/auth/sign-in`，运行既有核心 E2E 回归，验证真实浏览器经同域反代完成登录表单提交、Dashboard 加载、受保护路由跳转与退出登录闭环。
- **参考先例（Prior Art）**：
  - 认证、登录日志、限流、Turnstile Mock、零窗口吊销与 **Impersonation** 沿用既有 `apps/api` 认证集成测试模式。
  - 静态边界与打包扫描沿用既有 `apps/admin` 架构边界测试模式。
  - 浏览器全链路回归沿用既有 Playwright 核心回归套件。

## Out of Scope

- **个人中心、自助改密、忘记密码与本人设备管理功能**：属于独立业务特性规格，不在本次纯架构边界收口内实现（本次收口后，个人中心与忘记密码可直接无缝构建在统一 Hono OpenAPI 路由与 Hono CAPTCHA 中间件之上）。
- **Session 存储模型改造（取消 Redis 二级存储改纯 PostgreSQL）**：本次保持现有 Redis `secondaryStorage` 与禁用 `cookieCache` 的零窗口方案不变，避免与 HTTP 边界收口混在一个变更中引入回归风险；若后续决定简化存储层，另立专项评估。
- **企业 SSO / OAuth2 / OIDC / Passkey / 2FA 新认证方式**：不在本次范围内；未来引入需要浏览器跳转回调的协议时，按单路径显式白名单挂载。
- **ALTCHA 完整自托管人机校验实现**：继续保持既有的配置保留槽位与 fail-fast 行为。

## Further Notes

- 本次收口彻底消除了 Better Auth 公开路由与 Hono 业务路由双轨并存的历史包袱：后续实现忘记密码（复用独立 Hono CAPTCHA 中间件与统一限流）或个人中心（复用 `runtime.protect`）时，不再需要进程内伪造请求代理给 `auth.handler`，也无需维护多处黑名单。
- 实施阶段若涉及 `apps/api` 内置 Better Auth 权限校验（`admin()` 插件），仍仅限进程内经 `sessionGovernance` 在通过自定义 RBAC 与五级 **Data Scope** 校验后调用；由于 HTTP 层已彻底不挂载 `/api/auth/*`，外部请求已无任何通路可直接触达 `admin()` 插件端点。
