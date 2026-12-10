<div align="center">
  <img src="./apps/web/public/favicon.svg" alt="TanStack Admin" width="64" height="64" />
  <h1>TanStack Admin</h1>
  <p><strong>基于 TanStack Start、Hono 与 Drizzle 的企业级 RBAC 后台管理平台 Monorepo</strong></p>
  <p>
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

**TanStack Admin** 面向中大型团队的企业级后台管理底座，围绕**层级组织树**、**动态角色权限**、**五级行级数据隔离（Data Scope）**与**强治理会话**构建，兼顾端到端类型安全、零漂移 OpenAPI 契约与开箱即用的生产编排。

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

## 工作区结构

| 路径                  | 端口   | 说明                                                                                    |
| :-------------------- | :----- | :-------------------------------------------------------------------------------------- |
| `apps/admin`          | `3000` | TanStack Start 企业级后台工作台（通过同源 `/api` 代理访问后端）                         |
| `apps/api`            | `3001` | 独立 Hono OpenAPI 认证与业务 API，提供原生 **Session** 管理和 Scalar `/reference` 文档  |
| `apps/web`            | `3002` | Fumadocs（TanStack Start + MDX）项目官网与中文文档站，支持离线检索与 `/llms.txt`        |
| `packages/shared`     | —      | 跨端共享 Zod v4 校验、错误码、`PERMISSION_CATALOG`、`DataScope`、脱敏与 Tiptap AST 校验 |
| `packages/db`         | —      | Drizzle ORM Schema、迁移、PostgreSQL `ltree`/`jsonb`、AES-256-GCM 加解密与 Data Scope   |
| `packages/api-client` | —      | 基于 OpenAPI 3.1 静态生成的强类型 `openapi-fetch` + React Query SDK                     |
| `packages/ui`         | —      | `apps/admin` 专用的 shadcn/ui 与 Tiptap 3 共享组件库                                    |
| `docker/`             | —      | PostgreSQL 初始化脚本与生产 Caddyfile                                                   |
| `docs/adr/`           | —      | 正式架构决策记录（ADR-0001 ~ ADR-0011）                                                 |
| `GLOSSARY.md`         | —      | 项目统一领域术语表                                                                      |

## 快速开始

### 环境要求

- **Node.js** 24 LTS (`>= 24.10.0`)
- **pnpm** `11.25.0`（推荐通过 Corepack 管理）
- **Docker**（用于启动 PostgreSQL 17、Redis 7 与 RustFS）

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

## 升级已有本地数据库

迁移 `0017` 保留已有 **User**、角色关联和业务数据。旧密码、会话与密码重置链接在升级后失效。旧库中缺少 `username` 的记录须在迁移前补齐登录用户名。

启动新版 API 前，在已有 `.env` 中设置至少 32 个字符的 `AUTH_SECRET`，并确认 `APP_URL` 为浏览器访问的后台地址。已有管理员的密码不会被 `pnpm db:seed` 覆盖。需要通过邮件恢复管理员访问时，请启用本地 SMTP（例如 Mailpit），并使用旧库中已有管理员的邮箱申请重置。

## 常用命令

```bash
# 开发与构建
pnpm dev            # 启动 API (3001) + Admin (3000)
pnpm dev:web        # 单独启动官网与文档站 (3002)
pnpm dev:all        # 启动全部工作区应用
pnpm build          # 全工作区构建（含 apps/web 静态预渲染）

# 数据库
pnpm db:generate    # 根据 Drizzle Schema 生成迁移文件
pnpm db:migrate     # 执行数据库迁移
pnpm db:seed        # 写入初始种子数据

# 质量门禁与契约校验
pnpm check          # Oxfmt 格式检查 + Oxlint (type-aware) + 全工作区 TypeScript 检查
pnpm test           # 全工作区单元测试与 Testcontainers 集成测试
pnpm openapi:sync   # 重新生成 OpenAPI 3.1 静态 SDK
pnpm openapi:check  # 校验 OpenAPI 3.1 契约与生成 SDK 无漂移
```

<details>
<summary>添加 shadcn/ui 组件到 <code>@workspace/ui</code></summary>

`@workspace/ui` 仅服务于 `apps/admin` 后台工作台（`apps/web` 独立使用 `fumadocs-ui`，不混用 `@workspace/ui` 样式变量）。新增组件请以 `apps/admin` 为上下文执行：

```bash
pnpm dlx shadcn@latest add button -c apps/admin
```

组件会生成到 `packages/ui/src/components` 目录，在 `apps/admin` 中通过如下方式引入：

```tsx
import { Button } from "@workspace/ui/components/button";
```

</details>

## 生产部署

仓库提供基于 Docker Compose 与 Caddy 的生产编排方案，自动省略本地端口映射文件，使 PostgreSQL、Redis 与 RustFS 仅暴露在内部 Docker 网络中，由 Caddy 统一处理边缘 TLS 与同源路由：

```bash
pnpm prod:config    # 校验合并后的生产配置
pnpm prod:up        # 启动生产服务栈
pnpm prod:down      # 停止生产服务栈
```

> [!IMPORTANT]
> 生产环境启动前，请务必在 `.env` 或部署环境中配置强随机密钥：`AUTH_SECRET`、`FIELD_ENCRYPTION_KEY`、`S3_ACCESS_KEY`、`S3_SECRET_KEY` 以及数据库/Redis 凭据。

## 文档与架构决策

- **完整文档站**：运行 `pnpm dev:web` 后访问 http://localhost:3002/docs，涵盖快速开始、认证与会话治理、组织树与 RBAC / Data Scope、系统配置与通知公告、审计与接口安全。
- **领域术语表**：[GLOSSARY.md](./GLOSSARY.md)
- **架构决策记录（ADR）**：
  - [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md)：独立 API 与 Admin 同源边界
  - [ADR-0002](./docs/adr/0002-openapi-static-codegen-over-rpc.md)：采用 OpenAPI 静态代码生成而非 RPC
  - [ADR-0004](./docs/adr/0004-ltree-org-tree-and-app-layer-datascope.md)：`ltree` 组织树与应用层 Data Scope
  - [ADR-0005](./docs/adr/0005-code-owned-permissions-and-static-routes.md)：代码归属的权限目录与静态路由
  - [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md)：单租户优先与多租户版本演进路线
  - [ADR-0007](./docs/adr/0007-fumadocs-web-docs-site.md)：Fumadocs 官网与文档站方案
  - [ADR-0011](./docs/adr/0011-native-cookie-session-authn-and-argon2id.md)：原生 Cookie Session 与 Argon2id
