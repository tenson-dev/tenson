# 01: 迁移工作区工具链与依赖基线（Catalog + Oxlint/Oxfmt + Lefthook）

**What to build:** 让整个 Monorepo 具备统一且零版本漂移的依赖管理（全仓锁定 Zod v4、TypeScript 等核心依赖）与快速严格的代码质量防线：本地提交时秒级自动修复暂存区代码格式与语法问题，推送和全仓检查时由类型感知 Lint 拦截后端悬空 Promise 等高危异步缺陷，同时保持既有 `apps/web` 的源码与配置完全不受影响。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 根目录启用 pnpm `catalog` 统一锁定跨包敏感依赖（含 TypeScript、Zod v4、Hono、Drizzle ORM、ioredis、React、TanStack Query），并与现有 `@workspace/ui` 保持单版本 Zod v4 兼容
- [x] 建立共享 TypeScript 基线配置（覆盖基础、Node 服务端与 React 前端场景），并精确锁定 Oxfmt 版本（去除 `^`）
- [x] 根目录迁移至 Oxlint（开启 `oxlint-tsgolint` 类型感知分析，强制拦截 `no-floating-promises`、`no-misused-promises`、`await-thenable` 与 `consistent-type-imports`）与 Oxfmt（覆盖 TS/TSX/CSS/JSON/YAML/Markdown 及 Import / `package.json` / Tailwind v4 类名排序），移除根目录原有 ESLint 与 Prettier 配置
- [x] Oxlint 与 Oxfmt 明确忽略 `apps/web` 与全部生成目录，`apps/web` 源码与配置零改动
- [x] 配置分层 Lefthook：`pre-commit` 仅对暂存区执行纯语法 Lint 自动修复与 Oxfmt 格式化并自动暂存；`pre-push` 执行全仓格式校验、类型感知 Lint 与 Typecheck
- [x] 全仓执行统一检查脚本通过；人为引入一个未 `await` 的异步调用时，`lint` 能够稳定报错阻断

## Comments

- Completed on `feat/01-foundation-and-openapi-pipeline`: migrated to pnpm `catalog` (Zod v4 unified across root & `@workspace/ui`), `@workspace/tsconfig`, Oxlint (`oxlint-tsgolint` via `--type-aware`), exact-pinned Oxfmt (`0.81.0`), and tiered Lefthook hooks. Verified `pnpm check` green and confirmed `typescript/no-floating-promises` blocks unawaited Promises.
