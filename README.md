<div align="center">
  <h1><img src="./apps/admin/public/tenson.svg" alt="Tenson" width="220" /></h1>
  <p><strong>基于 TanStack Start、Hono 与 Drizzle 的企业级 RBAC 后台管理平台 Monorepo</strong></p>
  <p>
    <a href="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml"><img src="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://github.com/tenson-dev/tenson/releases"><img src="https://img.shields.io/github/v/release/tenson-dev/tenson?include_prereleases&amp;label=Release" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.10-339933?logo=node.js&logoColor=white" alt="Node.js >= 24.10" />
    <img src="https://img.shields.io/badge/pnpm-11.25-F69220?logo=pnpm&logoColor=white" alt="pnpm 11" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 17" />
    <img src="https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&logoColor=white" alt="OpenAPI 3.1" />
  </p>
  <p>
    <strong>简体中文</strong> · <a href="./README.en.md">English</a>
  </p>
</div>

---

**Tenson** 是一个**业务无关的通用型企业级后台与 AI 智能体开发底座**，提供**层级组织树**、**动态角色权限**、**五级行级数据隔离（Data Scope）**、**Session 治理**与**可扩展 AI Agent 运行时**，并通过 OpenAPI 静态契约连接前后台，供团队在其上自由构建任意垂直业务系统。

## 核心特性

### 组织与权限治理

- **PostgreSQL `ltree` 组织树**：借助 GiST 索引高效支持任意深度部门的祖先/子树查询与结构调整。
- **动态 RBAC 权限目录**：代码内声明统一 `PERMISSION_CATALOG` 与静态路由守卫，前后端权限语义一致。
- **五级行级 Data Scope**：通过统一 `buildDataScopeFilter` 收口数据读写边界，支持全部、本部门、本部门及以下、自定义部门与仅本人隔离。

### 认证、加密与接口安全

- **原生 Cookie Session 与 Argon2id**。Hono OpenAPI 提供登录、登出和密码找回。PostgreSQL 管理 **Session**，支持即时吊销和模拟登录。
- **字段级加密与盲索引**：敏感字段（如手机号）采用 AES-256-GCM 密文存储，并结合盲索引实现精确检索与脱敏输出。
- **双层操作审计与防线**：自动记录业务操作 Diff 审计日志，内置 Redis 分级限流与请求幂等防重。

### 契约驱动的全栈体验

- **OpenAPI 3.1 静态契约**：`apps/api` 基于 Hono + `@hono/zod-openapi` 生成规范并内置 Scalar `/reference` 交互文档。
- **端到端强类型 SDK**：`packages/api-client` 静态生成 `openapi-fetch` + React Query 客户端，CI 通过 `pnpm openapi:check` 杜绝前后端契约漂移。
- **现代后台与内容能力**：`apps/admin` 基于 TanStack Start + React 19 + Tailwind CSS v4 + shadcn/ui，内置 Redis 缓存字典/系统参数与 Tiptap 3 JSON 通知公告。

### 后台工作台与运维

- **个人中心与地区偏好**支持编辑个人资料、修改密码和管理登录设备。后台和 API 支持简体中文、美国英语和日语。**User** 可保存 **Locale** 与 **Time Zone**，用于界面文案、日期筛选和导出格式化。
- **表格视图**在当前浏览器按 **User** 和表格保存列显隐、列顺序、列宽与行密度。
- **文件与 Excel** 支持普通附件直传、整批校验后导入 **User**，以及按筛选结果或跨页勾选导出。大批量导出由 **Export Job** 异步执行。参见 [Excel 业务模块接入指南](./apps/web/content/docs/excel-import-export.mdx)。
- **定时任务与实时推送**支持配置和手动触发 **Scheduled Job**，并查看 **Job Log**。SSE 实时通知公告发布、导出完成和 **Session** 吊销。
- **运维监控**展示在线 **Session**、服务器和 Redis 缓存状态。API 提供 Pino 结构化日志与 OpenTelemetry 追踪，前后台支持 Sentry 错误监控。

### 工程化与文档体系

- **高速工具链**：pnpm 11 Catalog + Turborepo + Oxlint（type-aware）+ Oxfmt + Vitest（含 Testcontainers 集成测试）+ Lefthook。
- **独立官网与中文文档站**：`apps/web` 基于 Fumadocs（TanStack Start + MDX），支持静态预渲染、中文离线全文检索与 `/llms.txt` AI 文档输出。
- **生产级容器编排**：内置 Docker Compose 生产覆盖配置，集成 Caddy 自动 HTTPS 与同源代理，基础设施默认隔离在内网。

## 系统架构

```mermaid
flowchart LR
  Browser["Browser"] -->|HTTPS / Same-Origin| Proxy["Caddy / Dev Proxy"]
  Proxy -->|"/"| Admin["apps/admin<br/>TanStack Start :3000"]
  Proxy -->|"/api/*"| Api["apps/api<br/>Hono OpenAPI :3001"]
  Admin -. "openapi-fetch + React Query<br/>(packages/api-client)" .-> Proxy
  Api --> PG["PostgreSQL 17<br/>Session / ltree / Drizzle"]
  Api --> Redis["Redis 7<br/>Authorization Snapshot / Cache / Rate Limit"]
  Api --> RustFS["RustFS (S3)<br/>Object Storage"]
```

- **同源边界**：`apps/admin` 通过同源 `/api` 代理访问 `apps/api`，天然规避跨站 Cookie 复杂度（见 [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md)）。
- **单租户优先演进**：核心底座坚持清晰的单租户数据模型，待业务读写全面收口后再作为独立阶段演进多租户 SaaS（见 [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md)）。
- **业务无关的通用底座边界**：核心仓库只沉淀跨业务通用基础设施、治理能力与声明式扩展点，不内置垂直行业业务逻辑或特定外部渠道硬绑定（见 [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md)）。

## 工作区结构

Tenson 是独立维护的开源项目。根包名为 `tenson`，各工作区使用 `@tenson/<目录名>`，例如 `@tenson/admin` 和 `@tenson/ui`。

| 路径                  | 端口   | 说明                                                                                    |
| :-------------------- | :----- | :-------------------------------------------------------------------------------------- |
| `apps/admin`          | `3000` | TanStack Start 企业级后台工作台（通过同源 `/api` 代理访问后端）                         |
| `apps/api`            | `3001` | 独立 Hono OpenAPI 认证与业务 API，提供原生 **Session** 管理和 Scalar `/reference` 文档  |
| `apps/web`            | `3002` | Fumadocs（TanStack Start + MDX）项目官网与中文文档站，支持离线检索与 `/llms.txt`        |
| `packages/shared`     | —      | 跨端共享 Zod v4 校验、错误码、`PERMISSION_CATALOG`、`DataScope`、脱敏与 Tiptap AST 校验 |
| `packages/db`         | —      | Drizzle ORM Schema、迁移、PostgreSQL `ltree`/`jsonb`、AES-256-GCM 加解密与 Data Scope   |
| `packages/api-client` | —      | 基于 OpenAPI 3.1 静态生成的强类型 `openapi-fetch` + React Query SDK                     |
| `packages/ui`         | —      | `apps/admin` 专用的 shadcn/ui 与 Tiptap 3 共享组件库                                    |
| `packages/metering`   | —      | 服务端配额守卫与用量事件契约                                                            |
| `packages/agent`      | —      | Agent 服务端运行时、客户端与 UI 入口、内置 SOP                                          |
| `tooling/plop`        | —      | 全栈业务模块生成器                                                                      |
| `tooling/tsconfig`    | —      | 共享 TypeScript 配置                                                                    |
| `docker/`             | —      | PostgreSQL 初始化脚本与生产 Caddyfile                                                   |
| `docs/adr/`           | —      | 正式架构决策记录（ADR-0001 ~ ADR-0032）                                                 |
| `GLOSSARY.md`         | —      | 项目统一领域术语表                                                                      |

## 副驾驶与计量

AI 智能体与 AI 计量始终挂载。侧栏和快捷搜索按 `agent:*` 权限展示入口。使用副驾驶需要 `agent:chat` 权限，模拟登录期间不可用。关闭 `agent.chatEnabled` 可立即暂停新的对话生成，无需重启 API。默认记录 AI 用量，只有命中显式配置的配额规则才会因超限被拦截。

在 **AI 智能体 → 模型管理** 中添加服务配置，启用语言模型。打开 **智能体设置 → 场景分配**（`/agent/settings`），选择默认对话模型，按需开启记忆、评估和附件转写。查看需要 `agent:setting:read`，保存需要 `agent:setting:update`。保存后，新请求直接使用这些设置。切换向量模型后，系统在用户下次使用记忆时用原文重新生成向量，可能产生费用。用户可以在对话中明确要求遗忘某条记忆，或在个人中心删除。密钥由 API 加密保存，不要添加到 `VITE_*` 变量。

从仓库根目录运行 `pnpm exec intent list`，再用 `pnpm exec intent load @tanstack/ai#ai-core` 读取当前版本的官方指南。新增工具或接入配额时参阅[开发期框架指南](./.agents/skills/agent-tool-metering/SKILL.md)。业务 SOP 位于 `packages/agent/skills/`，随 API 镜像发布。

## 快速开始

### 环境要求

- **Node.js** 24 LTS (`>= 24.10.0`)
- **pnpm** `11.25.0`（推荐通过 Corepack 管理）
- **Docker**（用于启动 PostgreSQL 17、Redis 7 与 RustFS）
- **FFmpeg** 本地 Worker 处理音视频及相关集成测试和浏览器测试需要 `ffmpeg` 和 `ffprobe`。发行镜像已包含这两个命令。

### 本地启动

```bash
# 1. 复制环境变量并安装依赖
cp .env.example .env
pnpm install

# 2. 启动本地基础设施 (PostgreSQL 17 + Redis 7 + RustFS)
pnpm infra:up

# 3. 执行数据库迁移并写入种子数据
pnpm db:migrate
pnpm db:seed

# 4. 启动 API (3001) + Admin (3000)
pnpm dev
```

`pnpm infra:up` 在本地 RustFS 创建私有桶，允许 `APP_URL` 来源使用预签名 `PUT` 上传和 `GET` 预览。API 使用 `S3_ENDPOINT` 读写，浏览器使用 `S3_PUBLIC_ENDPOINT`（留空时使用 `S3_ENDPOINT`）。更改后台地址后，重新运行 `pnpm infra:up` 会重设本地桶的跨域规则，保留已有对象。

`pnpm infra:up` 启动 [Mailpit 收件箱](http://127.0.0.1:18025)。新建的开发环境通过 `127.0.0.1:11025` 发送测试邮件，邮件只保存在本机。已有环境按 `.env.example` 更新邮件配置后重启 API 和 Worker。

本地示例默认关闭。先在 `.env` 同时设置 `ENABLE_DEMO_MODULES=true` 和 `VITE_ENABLE_DEMO_MODULES=true`，依次执行 `pnpm db:migrate`、`pnpm db:seed`，重启 API、Worker 和 Admin。生产镜像默认不提供示例页。

登录后从 `/components` 打开「业务附件示例」(`/examples/attachments`)，在 `/system/files` 按单号追溯。参见[业务附件接入指南](./apps/web/content/docs/files-and-attachments.mdx#运行业务附件示例)，了解字段规则、权限、事务内保存和回收验证。

> [!TIP]
> 如需单独启动文档站，运行 `pnpm dev:web`；如需一次性启动全部应用（Admin + API + Web），运行 `pnpm dev:all`。

### 本地服务入口

| 服务                        | 地址                            | 说明                         |
| :-------------------------- | :------------------------------ | :--------------------------- |
| 后台工作台 (`apps/admin`)   | http://localhost:3000           | 企业级管理后台               |
| API 交互文档 (`apps/api`)   | http://localhost:3001/reference | Scalar OpenAPI 3.1 文档      |
| 项目官网与文档 (`apps/web`) | http://localhost:3002/docs      | 完整中文架构与开发文档       |
| RustFS 控制台               | http://localhost:9001           | 本地 S3 兼容对象存储管理界面 |

> [!NOTE]
> 本地开发首次初始化数据库后，默认 **Super Admin** 的用户名为 `admin`，密码为 `Aa123456!`。

## 常用命令

```bash
# 开发与构建
pnpm dev                # 启动 API (3001) + Admin (3000)
pnpm dev:web            # 单独启动官网与文档站 (3002)
pnpm dev:all            # 启动全部工作区应用
pnpm build              # 全工作区构建（含 apps/web 静态预渲染）
pnpm gen:module         # 打开业务模块生成向导

# 数据库
pnpm db:generate        # 根据 Drizzle Schema 生成迁移文件
pnpm db:migrate         # 执行数据库迁移
pnpm db:seed            # 初始化系统数据并同步 Permission 目录

# 质量门禁与契约校验
pnpm check              # 格式、类型感知 Lint、架构、TypeScript 和国际化检查
pnpm architecture:check # 单独运行仓库和应用架构测试，无需 Docker
pnpm i18n:check         # 单独校验三语词条 Key 与 ICU 占位符
pnpm openapi:sync       # 重新生成 OpenAPI 3.1 静态 SDK
pnpm openapi:check      # 校验 OpenAPI 3.1 契约与生成 SDK 无漂移
```

### 如何选择测试命令

| 根目录命令               | 检查内容                                                 | 运行条件                                                                            |
| ------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm test:unit`         | 独立规则、组件、应用行为、架构、词条检查器和 Plop 生成器 | 无需 Docker 或 Admin、Web 构建产物                                                  |
| `pnpm test:integration`  | API 与 DB 的真实服务场景                                 | Docker 可用，Testcontainers 按需启动 PostgreSQL、Redis 和 RustFS                    |
| `pnpm test`              | 普通组与集成组的并集，含仓库和工具检查                   | Docker 可用                                                                         |
| `pnpm test:build`        | Admin 生产服务器与客户端产物、Web 预渲染页面和搜索索引   | 先运行 `pnpm build`。缺少必要产物时检查失败                                         |
| `pnpm test:e2e`          | Playwright 浏览器业务流程                                | Chromium、同源 API 与 Admin、已迁移并写入种子数据的数据库、Redis、RustFS 和 Mailpit |
| `pnpm test:scaffold-e2e` | 实际生成业务模块并复核编译、词条、测试和架构约束         | 单独运行。生成期间会临时改写当前工作树，结束后恢复                                  |

各工作区的 Vitest 用例放在与 `src` 同级的 `tests`，按业务归档。跨工作区约束在根目录 `tests/architecture`，浏览器流程在 `e2e`。例如，表格渲染归 `packages/ui/tests/blocks/data-table`，按 **User** 保存视图归 `apps/admin/tests/lib`，刷新恢复归 `e2e/table-view-preferences.spec.ts`。

浏览器验收请使用独立的测试数据库、Redis 和私有对象存储。为测试 API 和 Playwright 导出 `DATABASE_URL` 和 `E2E_ISOLATED_DATABASE=true`，执行 `pnpm db:migrate`、`pnpm db:seed` 后分别启动 `pnpm --filter @tenson/api dev:e2e` 和 `pnpm --filter @tenson/admin dev`。隔离模式下测试 API 会创建本地模型连接，并使用模拟对话适配器。运行 `pnpm test:e2e` 验证完整流程，或运行 `pnpm test:e2e e2e/agent.spec.ts` 单独验证副驾驶。

在独立的本地 Compose 环境启动后台后，可以验证新桶直传。测试会在上传两份文件后重跑当前项目的 `rustfs-init`，再上传一份文件，逐一核对下载内容和匿名访问限制。仅在测试目标使用当前 Compose 项目的私有桶时开启该测试。

```bash
pnpm exec playwright install chromium
E2E_RUSTFS_REINIT=1 pnpm test:e2e e2e/rustfs-upload.spec.ts
```

<details>
<summary>添加 shadcn/ui 组件到 <code>@tenson/ui</code></summary>

`@tenson/ui` 仅服务于 `apps/admin` 后台工作台（`apps/web` 独立使用 `fumadocs-ui`，不混用 `@tenson/ui` 样式变量）。新增组件请以 `apps/admin` 为上下文执行：

```bash
pnpm dlx shadcn@latest add button -c apps/admin
```

组件会生成到 `packages/ui/src/components` 目录，在 `apps/admin` 中通过如下方式引入：

```tsx
import { Button } from "@tenson/ui/components/button";
```

</details>

## 生产部署

生产 Docker Compose 通过 Caddy 提供后台 HTTPS 入口，并将 `/api` 请求代理到同源 API。PostgreSQL、Redis 和内置 RustFS 位于 Docker 内网。官网与文档站可独立静态部署，详见 [部署指南](./apps/web/content/docs/deployment.mdx)。

### 1. 配置生产环境

将仓库根目录的 `.env.production.example` 复制为 `.env.production`，填入独立的生产密钥，并将 `APP_DOMAIN` 对应的域名指向部署主机。使用默认端口时，Caddy 通过主机的 `80` 和 `443` 对外提供服务。升级现有 Compose 部署时，将 `COMPOSE_PROJECT_NAME` 设为当前生产项目名，以继续使用原有数据卷。

| 环境变量                                  | 配置                                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `APP_DOMAIN`、`APP_URL`                   | 后台域名及其完整 HTTPS 地址，例如 `admin.example.com` 和 `https://admin.example.com`。                                 |
| `POSTGRES_PASSWORD`、`REDIS_PASSWORD`     | 给 Compose 内的服务设置生产密码。显式配置 `DATABASE_URL` 或 `REDIS_URL` 时，连接地址须能从容器访问，凭据须与服务一致。 |
| `AUTH_SECRET`                             | 至少 32 个字符的随机值，用于派生 **Session** 和密码重置凭证摘要。                                                      |
| `FIELD_ENCRYPTION_KEY`、`BLIND_INDEX_KEY` | 分别生成 64 个十六进制字符的随机值，用于字段加密和盲索引。                                                             |
| `S3_ACCESS_KEY`、`S3_SECRET_KEY`          | 对象存储的生产访问凭据。                                                                                               |

配置 `S3_ENDPOINT` 指向对象存储的内网入口。使用内置 RustFS 时设置 `COMPOSE_PROFILES=rustfs` 与 `S3_ENDPOINT=http://rustfs:9000`。将 `S3_PUBLIC_ENDPOINT` 设为与 Admin 不同、同样指向 Caddy 的 HTTPS 域名，Caddy 会启用独立对象存储站点。桶的 CORS 需允许 `APP_URL` 来源的 `PUT` 和 `GET`，允许请求头 `Content-Type` 和 `If-None-Match`。可在 API 和 Worker 上配置 `CLAMAV_HOST` 和 `CLAMAV_PORT`（默认 3310）启用异步扫描。参阅[文件校验与扫描](apps/web/content/docs/files-and-attachments.mdx)。

### 2. 构建镜像并迁移数据库

启动 API 和 Worker 前，先在 PostgreSQL 17 主库上执行独立迁移。使用外部数据库时，请提前安装 `ltree` 和 `vector` 扩展。升级已有实例前请阅读[版本升级与数据库迁移](./apps/web/content/docs/upgrade-and-migrations.mdx)。

Compose 默认将源码构建为 `ghcr.io/tenson-dev/tenson-api:0.1.0` 和 `ghcr.io/tenson-dev/tenson-admin:0.1.0`。API、Worker 和迁移任务共用 API 镜像。使用 [GitHub Release](https://github.com/tenson-dev/tenson/releases) 对应的已发布镜像时，在 `.env.production` 中将 `API_IMAGE`、`ADMIN_IMAGE` 设为同一版本，用 `docker compose --env-file .env.production -f docker-compose.prod.yml pull api admin` 取代下方的构建命令。

```bash
pnpm prod:config
docker compose --env-file .env.production -f docker-compose.prod.yml build api admin
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm migrate
```

### 3. 初始化首个 Super Admin

首次部署前，在当前 Shell 导出管理员的真实邮箱 `SEED_SUPER_ADMIN_EMAIL` 和强密码 `SEED_SUPER_ADMIN_PASSWORD`。默认用户名为 `admin`。权限目录变化后重跑 Seed，不会覆盖已有密码。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps \
  --env SEED_SUPER_ADMIN_EMAIL --env SEED_SUPER_ADMIN_PASSWORD \
  api node --conditions=production --enable-source-maps apps/api/dist/scripts/seed.js
```

生产环境在 `.env.production` 配置 SMTP 或 Resend 后重启 API 和 Worker。未配置时，普通用户请联系管理员重置密码。超级管理员可在服务器的私密交互终端运行下方命令，将末尾的 `admin` 替换为实际用户名。打开输出的一次性链接，在 30 分钟内完成重置。链接等同于凭据，勿转发或记录。重置会撤销已有会话，保留 MFA。

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps api node --conditions=production apps/api/dist/scripts/recover-admin.js admin
```

自定义 HTTPS 端口时，`APP_DOMAIN` 仅填主机名，`APP_URL` 和 `S3_PUBLIC_ENDPOINT` 均包含 `CADDY_HTTPS_PORT` 的对外端口。Caddy 容器内监听 443。更改来源后重跑 `rustfs-init` 更新桶的 CORS。

### 4. 启动并验证服务

```bash
pnpm prod:up
```

通过 `APP_URL` 打开后台并登录，依次查看 `/livez` 与 `/readyz`，核对 API 存活、依赖连通和排水状态。Compose 默认启动独立 Worker。使用 `pnpm prod:down` 停止生产服务栈。

## 文档与架构决策

- **完整文档站**：运行 `pnpm dev:web` 后访问 http://localhost:3002/docs，涵盖快速开始、认证与会话治理、组织树与 RBAC / Data Scope、系统配置与通知公告、审计与接口安全。
- **产品路线图**：[Product Roadmap (#54)](https://github.com/tenson-dev/tenson/issues/54) · [GitHub Milestones](https://github.com/tenson-dev/tenson/milestones)（统筹底座治理、工作台体验、开发者生态、运维/多租户与 AI Agent 五大演进主线）
- **领域术语表**：[GLOSSARY.md](./GLOSSARY.md)
- **架构决策记录（ADR）**：
  - [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md) · 独立 API 与 Admin 同源边界
  - [ADR-0002](./docs/adr/0002-openapi-static-codegen-over-rpc.md) · 采用 OpenAPI 静态代码生成而非 RPC
  - [ADR-0004](./docs/adr/0004-ltree-org-tree-and-app-layer-datascope.md) · `ltree` 组织树与应用层 Data Scope
  - [ADR-0005](./docs/adr/0005-code-owned-permissions-and-static-routes.md) · 代码归属的权限目录与静态路由
  - [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md) · 单租户优先与多租户版本演进路线
  - [ADR-0007](./docs/adr/0007-fumadocs-web-docs-site.md) · Fumadocs 官网与文档站方案
  - [ADR-0008](./docs/adr/0008-preference-driven-fullstack-i18n.md) · 偏好驱动的全栈国际化
  - [ADR-0009](./docs/adr/0009-user-timezone-preferences-and-cron-utc-boundary.md) · 用户时区与 UTC 调度
  - [ADR-0010](./docs/adr/0010-polymorphic-entity-translations-for-dynamic-data.md) · 动态实体翻译
  - [ADR-0011](./docs/adr/0011-native-cookie-session-authn-and-argon2id.md) · 原生 Cookie Session 与 Argon2id
  - [ADR-0012](./docs/adr/0012-code-owned-system-settings-over-system-configs.md) · 代码声明的系统设置与配置覆盖
  - [ADR-0013](./docs/adr/0013-module-defined-excel-imports-and-exports.md) · 业务模块独立声明 Excel 导入和导出
  - [ADR-0014](./docs/adr/0014-module-authorization-for-excel-files.md) · 按来源模块授权下载导出文件和导入错误报告
  - [ADR-0015](./docs/adr/0015-polymorphic-attachment-references.md) · 通用附件引用与业务事务
  - [ADR-0016](./docs/adr/0016-source-based-file-retention.md) · 按文件来源决定留存与回收
  - [ADR-0017](./docs/adr/0017-file-and-record-authorization.md) · 文件和业务记录分别授权
  - [ADR-0018](./docs/adr/0018-cookie-session-origins-and-optional-cors.md) · Cookie Session 可信来源与可选 API CORS
  - [ADR-0019](./docs/adr/0019-user-soft-delete-and-db-runtime-hardening.md) · 用户软删除归档与数据库运行时加固
  - [ADR-0020](./docs/adr/0020-record-bound-field-encryption-and-blind-index-rotation.md) · 字段加密与记录绑定、盲索引密钥轮换
  - [ADR-0021](./docs/adr/0021-multi-factor-authentication-and-policy.md) · 多因素认证与策略执行
  - [ADR-0022](./docs/adr/0022-log-cold-archive-and-outbound-webhooks.md) · 日志导出、清理前冷归档与出站 Webhook
  - [ADR-0023](./docs/adr/0023-user-scoped-agent-memory-in-account-center.md) · 个人中心按用户管理智能体记忆
  - [ADR-0024](./docs/adr/0024-ai-agent-module-and-console-architecture.md) · AI 智能体模块、控制台架构与 AI 专属计量
  - [ADR-0025](./docs/adr/0025-agent-model-connections.md) · 通过模型连接共享凭据
  - [ADR-0026](./docs/adr/0026-agent-model-assignments.md) · 对话、记忆、评测与附件转写的模型分配
  - [ADR-0027](./docs/adr/0027-optional-agent-model-assignments.md) · 按需配置对话以外的模型用途
  - [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) · 业务无关的通用底座边界
  - [ADR-0029](./docs/adr/0029-always-on-agent-and-metering.md) · 常驻的 AI 智能体与 AI 计量
  - [ADR-0030](./docs/adr/0030-upload-validation-and-scan.md) · 直传文件的内容校验与扫描放行
  - [ADR-0031](./docs/adr/0031-credential-lifecycle.md) · 密码生命周期与凭据投递
  - [ADR-0032](./docs/adr/0032-bearer-credentials-and-enterprise-sso.md) · Bearer 凭据与企业单点登录

## 参与贡献、安全与许可证

- **参与贡献**：欢迎提交 Issue 与 Pull Request，贡献流程、分支规范与本地门禁详见 [CONTRIBUTING.md](./CONTRIBUTING.md)，社区互动请遵守 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。
- **安全披露**：如发现安全漏洞，请勿在公开 Issue 中披露，请按 [SECURITY.md](./SECURITY.md) 指引通过私密渠道报告。
- **变更日志**：各版本更新记录见 [CHANGELOG.md](./CHANGELOG.md)。
- **开源协议**：本项目基于 [MIT License](./LICENSE) 开源。
