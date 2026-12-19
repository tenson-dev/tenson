# 06: 双服务 `turbo prune` 多阶段生产容器、Admin 生产运行时与 Caddy 生产编排

**What to build:** 部署运维人员能够基于 `turbo prune` 构建最小化、非 root 运行的 `api` 与 `admin` 双服务生产容器镜像，通过单条前置迁移命令完成数据库结构升级后，使用生产 Docker Compose 与自动 HTTPS 的 Caddy 边缘反代一键拉起完整后台生产拓扑（内部数据层不对外暴露、SSE 无缓冲实时推送、前后端均内置健康探针与平滑停机）。

**Blocked by:** 02: 前后端 Sentry 异常告警与 SourceMap 构建上传闭环, 03: 优雅停机全链路排空、探针摘流与独立生产迁移入口

**Status:** resolved

- [x] 为管理端补齐独立生产 Node SSR HTTP 运行时与启动命令：正确托管客户端静态资源与 TanStack Start SSR 服务端处理器，保留 SSR 向内部 API 转发请求头与 Cookie 语义，暴露轻量健康检查端点并响应 `SIGTERM` / `SIGINT` 优雅关闭，同时保持零服务端数据库/认证泄漏边界（ADR-0001）
- [x] 新增 `.dockerignore` 与 `api` 多阶段生产 Dockerfile：基于 `turbo prune --scope=@tenson/api --docker` 裁剪最小依赖与源码，仅安装生产运行时所需依赖，以非 root 用户运行编译后的 API 产物，内置指向 `/api/health` 的 `HEALTHCHECK`，并支持以覆盖启动命令方式执行 03 提供的独立生产数据库迁移入口（容器默认启动绝不自动跑迁移）
- [x] 新增 `admin` 多阶段生产 Dockerfile：基于 `turbo prune --scope=@tenson/admin --docker` 裁剪最小依赖与源码，构建 SSR 与静态产物并以非 root 用户运行生产服务端入口，内置健康检查
- [x] 完善生产 Docker Compose 与 Caddy 生产配置：为 `api` 与 `admin` 声明 `build` 上下文、资源健康检查与 `service_healthy` 依赖关系，透传可观测性环境变量（`OTEL_*`、`SENTRY_*`、慢 SQL 阈值等），明确独立发版前迁移执行方式（如独立一次性 `migrate` profile/命令）；确保 Caddy 配置支持 `APP_DOMAIN` 自动签发 HTTPS 证书、`/api/events/stream*` 关闭缓冲、`/api/*` / `/doc` / `/reference*` 转发至 `api` 且其余路径转发至 `admin`
- [x] 验证 `prod:config` 编排校验通过，且双服务多阶段 Docker 镜像均可成功构建；通过容器化冒烟验证确认两容器均以非 root 身份运行、发版前独立迁移可执行、API `/api/health` 与管理端 SSR 探针均返回健康状态，并确认全仓检查与受影响测试全绿

**Resolution note:** 已交付 `apps/admin/server.mjs` 独立生产 SSR 运行时（含 `/healthz`、`dist/client` 静态托管与 `.map` 阻断、`SIGTERM` 优雅退出及 `prod-server.test.ts` 自动化测试）、`.dockerignore`、`docker/api.Dockerfile` 与 `docker/admin.Dockerfile`（基于 `turbo prune --docker`、非 root UID `1001`、内置 `HEALTHCHECK` 与独立 `migrate-cli` 支持），并加固 `docker-compose.prod.yml`（新增 `migrate` profile、`service_healthy`、可观测性/停机环境变量透传）与 `docker/caddy/Caddyfile.prod`。已完成真实双镜像构建、非 root UID 校验、容器内独立迁移执行、`/api/health` + `/healthz` + SSR `/login` 实测冒烟及 `prod:config` 校验。
