# Fumadocs 项目官网与文档站（`apps/web`）

**Status:** ready-for-agent
**Related ADRs:** ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0005, ADR-0006, ADR-0007

## Problem Statement

当前 `apps/web` 仅为初始化阶段遗留的最小空壳模板（仅含 `__root.tsx` 与占位 `index.tsx`），既无法对外展示 TanStack Admin 的项目定位与核心特性，也缺少面向开发者的结构化文档站。

## Solution

删除旧的 `apps/web`，使用 **Fumadocs + TanStack Start + Fumadocs MDX** 重新初始化 `apps/web`（保持包名 `web`、开发端口 `3002`、`pnpm dev:web`），打造独立可静态预渲染、带客户端静态搜索与 `llms.txt` 输出的简体中文项目官网（`/`）与文档站（`/docs/*`）。

## Decisions (Settled via `/grill-with-docs`)

1. **框架与工具链**：Fumadocs + TanStack Start + Fumadocs MDX，对齐仓内 Vite、Tailwind CSS v4、React 19、pnpm catalog、Turborepo、Oxlint/Oxfmt 与 Lefthook。
2. **渲染与搜索**：开启静态预渲染（Prerender）与客户端静态搜索（静态搜索索引 `/api/search` 预渲染为静态 JSON + Orama 客户端检索），零耦合 `apps/api`、PostgreSQL 或 Redis。
3. **语言策略**：首批纯简体中文（`/` 官网、`/docs/*` 文档），预留 Fumadocs `i18n` 扩展空间。
4. **首版内容**：
   - `/` 官网首页：Hero、核心能力矩阵、架构分层概览、快速启动命令与文档/后台入口。
   - `/docs/*` 核心文档：
     - 快速开始（环境准备、基础设施启动、数据库迁移与初始化、本地启动与默认超管登录）
     - 核心架构与 ADR 导读（ADR-0001 ~ ADR-0007 关键设计决策）
     - 认证与会话治理（Pure HttpOnly Cookie、双平面架构、登录日志、限流、Turnstile、即时封禁与 Impersonation）
     - 组织树与 RBAC / Data Scope（PostgreSQL `ltree`、五级数据范围、防提权与事务级授权快照失效）
     - API 契约与开发规范（OpenAPI 3.1 静态生成、`@workspace/api-client`、Scalar `/reference` 入口、术语表 `GLOSSARY.md` 与质量门禁）
     - 部署指南（独立静态托管 `apps/web` 与 Docker/Caddy 生产部署）
5. **样式隔离**：`apps/web` 使用 `fumadocs-ui` + Tailwind CSS v4 独立主题体系，不混用 `@workspace/ui`；同步将根 `README.md` 中的 shadcn 组件示例路径更新为 `apps/admin`。
6. **AI 友好产物**：输出 `/llms.txt` 与 `/llms-full.txt`（并在预渲染阶段一并生成），API 交互文档链接至 `apps/api` 的 `/reference`（不引入 `fumadocs-openapi`）。
7. **生产编排**：不改动 `docker-compose.prod.yml` 与 Caddy 配置。

## Testing & Verification

- 自动化测试（`apps/web` Vitest 单元/集成测试）：
  - 文档源加载器（`source.getPages()`）覆盖所有核心文档路由，标题/描述/MDX 内容非空且无断链 slug。
  - 搜索索引导出与 `llms.txt` / `llms-full.txt` 生成器返回有效结构，覆盖全部文档页面。
  - 构建边界检查：`apps/web` 零依赖、零引入 `@workspace/db` / `@workspace/auth/server` / `pg` / `ioredis`。
- 全仓门禁：`pnpm check`、`pnpm test`、`pnpm build`（验证 `apps/web` 预渲染输出含 `/`、`/docs/*`、`/api/search`、`/llms.txt`、`/llms-full.txt`）与 `pnpm openapi:check` 全部通过。
