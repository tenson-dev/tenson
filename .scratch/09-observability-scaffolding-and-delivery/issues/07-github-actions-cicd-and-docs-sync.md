# 07: GitHub Actions 全量 CI/CD 流水线与文档站同步（含 PgBouncer 扩容指南）

**What to build:** 发布工程师与团队成员在每次提交 PR 或合入主分支时，拥有覆盖代码规范、契约零漂移、类型检查、真实容器集成测试、端到端浏览器回归与生产镜像构建的全自动 GitHub Actions 门禁（配置 Sentry 凭证时自动关联 Release 上传 SourceMap），同时项目文档站完整沉淀可观测性配置、Plop 模块生成指南、发版前独立迁移与优雅停机机制、CI/CD 门禁清单以及多副本水平扩容挂载 PgBouncer Transaction Pooling 的生产运维指南。

**Blocked by:** 02: 前后端 Sentry 异常告警与 SourceMap 构建上传闭环, 03: 优雅停机全链路排空、探针摘流与独立生产迁移入口, 04: Plop CLI 现代业务模块代码生成器, 05: Playwright 同域端到端核心闭环回归测试套件, 06: 双服务 `turbo prune` 多阶段生产容器、Admin 生产运行时与 Caddy 生产编排

**Status:** resolved

- [x] 新增 GitHub Actions CI/CD 工作流，使用固定 Node 22 与 pnpm 缓存环境，在 PR 与主分支推送时强制按序执行门禁：格式校验（`format:check`）→ 类型感知 Oxlint（含 `oxlint-tsgolint`）→ OpenAPI 零漂移校验（`openapi:check`，检出生成产物存在未提交 diff 即阻断）→ 全仓 Typecheck
- [x] CI 工作流串联完整后端与脚手架验证阶段：执行单元测试与 Testcontainers 真实 PostgreSQL 17 / Redis 7 / RustFS 集成测试（覆盖优雅停机真实子进程测试与 Plop 脚手架生成编译验证测试）
- [x] CI 工作流串联端到端回归阶段：通过独立迁移入口完成数据库迁移与幂等种子初始化后，启动同域服务并执行 05 的 Playwright E2E 回归测试套件，失败时自动归档 Playwright 报告与 trace 工件
- [x] CI 工作流串联容器与发布交付阶段：验证 `api` 与 `admin` 双服务多阶段 Dockerfile 构建成功，并在存在 Sentry 发布密钥（如 `SENTRY_AUTH_TOKEN`）时按需执行前后端 SourceMap 上传与 Release 关联（无密钥 PR 自动跳过且不报错），同时校验文档站静态构建通过
- [x] 遵循 ADR-0007 同步更新文档站内容：新增可观测性（Pino 日志脱敏、OpenTelemetry 慢 SQL / 链路对接、Sentry SourceMap）与 Plop 代码生成脚手架文档页，配置合法 Lucide `icon` frontmatter 并同步目录与首页快捷文档入口
- [x] 更新部署文档：补齐发版前独立数据库迁移标准流程、`SIGTERM` 优雅停机与探针摘流机制、双服务 `turbo prune` 镜像构建与生产编排、GitHub Actions CI/CD 门禁说明，以及水平扩容至多副本或 Serverless 时在 PostgreSQL 前接入 PgBouncer（Transaction Pooling 兼容说明与关键连接池参数建议）
- [x] 执行全仓完成门禁：格式校验、类型感知 Lint、OpenAPI 零漂移校验、全仓 Typecheck、文档站构建（零 Unknown icon 警告）与受影响测试全部通过

**Resolution note:** 已新增 `.github/workflows/ci.yml`（按序覆盖 `quality-gates`、`unit-and-integration-tests`、`e2e` 与 `docker-and-release` 四个作业及可选 Sentry SourceMap 上传），并遵循 ADR-0007 新增 `apps/web/content/docs/{observability,scaffolding}.mdx`、完善 `deployment.mdx`（含独立迁移、优雅停机、双服务容器、CI/CD 与 PgBouncer Transaction Pooling 多副本扩容配置）并同步 `meta.json` 与首页 `QUICK_DOCS`；`apps/web` 全量 23 页预渲染构建零警告通过。
