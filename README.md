# TanStack Admin

企业级 RBAC 后台管理平台 Monorepo，提供层级组织树（PostgreSQL `ltree`）、动态角色权限、五级行级 Data Scope 隔离、Better Auth 会话治理、Redis 缓存字典/系统参数、Tiptap 3 JSON 通知公告、双层操作审计与 AES-256-GCM 字段加密/盲索引、Redis 分级限流与幂等防重，以及 OpenAPI 3.1 静态契约。

## 工作区结构

| 应用 / 包             | 端口   | 说明                                                                                             |
| --------------------- | ------ | ------------------------------------------------------------------------------------------------ |
| `apps/admin`          | `3000` | TanStack Start 企业级后台工作台（通过同源 `/api` 代理访问后端）                                  |
| `apps/api`            | `3001` | 独立 Hono + `@hono/zod-openapi` REST API、Better Auth 与 Scalar `/reference` 文档                |
| `apps/web`            | `3002` | Fumadocs（TanStack Start + MDX）项目官网与中文文档站，支持静态预渲染、离线全文搜索与 `/llms.txt` |
| `packages/shared`     | —      | 跨端共享 Zod v4 校验、错误码、`PERMISSION_CATALOG`、`DataScope`、敏感脱敏与 Tiptap AST 校验      |
| `packages/db`         | —      | Drizzle ORM Schema、迁移、PostgreSQL `ltree`/`jsonb`、AES-256-GCM 字段加解密与 Data Scope        |
| `packages/auth`       | —      | Better Auth 服务端工厂（`./server`）与浏览器客户端（`./client`）                                 |
| `packages/api-client` | —      | 基于 OpenAPI 3.1 静态生成的强类型 `openapi-fetch` + React Query SDK                              |
| `packages/ui`         | —      | `apps/admin` 使用的 shadcn/ui 与 Tiptap 3 共享组件库                                             |

## 快速开始

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm db:seed

# 启动 API (3001) + Admin (3000)
pnpm dev

# 单独启动项目官网与文档站 (3002)
pnpm dev:web
```

默认种子 **Super Admin**：用户名 `admin`，密码 `Admin123!`。完整文档请运行 `pnpm dev:web` 后访问 `http://localhost:3002/docs`。

## 常用工程命令

```bash
pnpm check          # 格式检查 + Oxlint (type-aware) + 全工作区 TypeScript 检查
pnpm test           # 全工作区单元测试与 Testcontainers 集成测试
pnpm build          # 全工作区构建（含 apps/web 静态预渲染）
pnpm openapi:check  # 校验 OpenAPI 3.1 契约与生成 SDK 无漂移
```

## 添加 shadcn/ui 组件

`@workspace/ui` 服务于 `apps/admin` 后台工作台（`apps/web` 独立使用 `fumadocs-ui`，不混用 `@workspace/ui` 样式变量）。新增组件请以 `apps/admin` 为上下文执行：

```bash
pnpm dlx shadcn@latest add button -c apps/admin
```

组件会生成到 `packages/ui/src/components` 目录，在 `apps/admin` 中通过如下方式引入：

```tsx
import { Button } from "@workspace/ui/components/button";
```
