# 02: 搭建本地开发基础设施与 `@workspace/shared` / `@workspace/db` 基座

**What to build:** 让开发者通过一条命令即可拉起完整的本地基础设施（自动启用 `ltree` 与 `pg_trgm` 扩展的 PostgreSQL 17、Redis 7、自动初始化私有桶的 MinIO 与 Caddy `:8080` 同域反代），同时交付零框架依赖的共享契约包 `@workspace/shared` 与服务端专属数据库包 `@workspace/db`，并通过真实容器集成测试验证数据库连接、Redis 连通性与 `ltree` 路径列读写。

**Blocked by:** 01: 迁移工作区工具链与依赖基线（Catalog + Oxlint/Oxfmt + Lefthook）

**Status:** resolved

- [x] 提供完整本地 Docker Compose 编排、环境模板与 Caddy 同域反代配置（统一端口约定：Caddy `:8080`、管理端 `:3000`、独立 API `:3001`、PostgreSQL `:5432`、Redis `:6379`、MinIO `:9000/:9001`，SSE 路径关闭响应缓冲），且环境模板文件可正常纳入版本控制
- [x] 执行基础设施启动命令后，PostgreSQL 17、Redis 7、MinIO 与 Caddy 全部健康就绪，PostgreSQL 自动启用 `ltree` 与 `pg_trgm` 扩展，MinIO 自动创建默认私有 Bucket
- [x] 初始化 `@workspace/shared`，提供初始 **Permission** 常量契约、五级 **Data Scope** 枚举常量以及基于 Zod v4 的通用分页、排序与统一业务错误响应 Schema
- [x] 初始化 `@workspace/db`（严格仅服务端使用），配置 Drizzle ORM、`pg.Pool` 连接池、PostgreSQL `ltree` 自定义列类型以及数据库健康探测能力，不自动在进程启动时执行迁移
- [x] 建立 Vitest + Testcontainers（真实 PostgreSQL 17 含 `ltree` + Redis 7）基础测试夹具并通过测试，验证数据库探活、Redis 探活以及 `ltree` 列存取与子树匹配查询

## Comments

- Completed on `feat/01-foundation-and-openapi-pipeline`: added Docker Compose (`postgres:17-alpine`, `redis:7-alpine`, `pgsty/silo` + `pgsty/mc` drop-in MinIO replacement bound on `:9000/:9001` after upstream Docker Hub removal, `caddy:2-alpine` with SSE `flush_interval -1` and overridable host port defaults), `.env.example`, `docker/postgres/init.sql`, `@workspace/shared` (5/5 unit tests passing), and `@workspace/db` (3/3 real PostgreSQL 17 + Redis 7 Testcontainers integration tests passing). Verified live PostgreSQL `ltree`/`pg_trgm` extensions and private MinIO bucket creation.
