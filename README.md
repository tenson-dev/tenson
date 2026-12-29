<div align="center">
  <h1><img src="./apps/admin/public/tenson.svg" alt="Tenson" width="220" /></h1>
  <p><strong>业务无关的通用开发底座，集成企业级 RBAC 后台与 AI Agent 平台</strong></p>
  <p>
    <a href="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml"><img src="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://github.com/tenson-dev/tenson/releases"><img src="https://img.shields.io/github/v/release/tenson-dev/tenson?include_prereleases&amp;label=Release" alt="Release" /></a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.10-339933?logo=node.js&amp;logoColor=white" alt="Node.js >= 24.10" />
    <img src="https://img.shields.io/badge/pnpm-11.25-F69220?logo=pnpm&amp;logoColor=white" alt="pnpm 11.25" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PostgreSQL-17%20%2B%20pgvector-4169E1?logo=postgresql&amp;logoColor=white" alt="PostgreSQL 17 + pgvector" />
    <img src="https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&amp;logoColor=white" alt="OpenAPI 3.1" />
  </p>
  <p>
    <a href="https://tenson.dev/docs">官网与文档</a> · <a href="#快速开始">快速开始</a> · <a href="#生产部署">生产部署</a> · <a href="https://github.com/tenson-dev/tenson/issues/54">产品路线图</a> · <a href="./CHANGELOG.md">更新日志</a>
  </p>
  <p><strong>简体中文</strong> · <a href="./README.en.md">English</a> · <a href="./README.ja.md">日本語</a></p>
</div>

Tenson 让后台操作和 AI 智能体共用一套权限规则。智能体调用工具时，仍受发起人的权限和数据范围约束。团队可以独立开发业务模块，再把其中的能力开放给智能体。

## Copilot 操作演示

![Copilot 展示停用外包用户的确认表单、人工审批和审计记录链接](./docs/assets/demo-copilot-hitl.gif)

Copilot 在操作者的数据范围内找到外包用户，执行高风险操作前先等待人工审批，获批后再停用用户、吊销会话，并将审批 ID 写入审计日志。

|  ![智能体工作台中的用户状态变更表单，可核对停用原因并批准或拒绝变更](./docs/assets/showcase-agent-hitl.png)<br>**智能体工作台与人工审批**  | ![用户管理页左侧为部门树，右侧列出用户所属部门、角色和状态](./docs/assets/showcase-users-rbac.png)<br>**部门树与用户角色管理** |
| :----------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------: |
| ![近 30 天各部门的 AI 用量曲线及全局、部门、用户和智能体配额规则](./docs/assets/showcase-agent-metering.png)<br>**部门 AI 用量与四类配额** |  ![深色模式下的角色列表，展示五种行级数据范围](./docs/assets/showcase-dark-governance.png)<br>**角色与数据范围（深色模式）**   |

## 核心能力

### 组织与 RBAC 治理

- **部门树** — PostgreSQL `ltree` 支持祖先与子树查询，移动部门时在同一事务中更新所有下级路径。
- **权限目录** — 代码中的 `PERMISSION_CATALOG` 统一定义权限。后台静态路由守卫和 API 鉴权使用同一套权限码。
- **行级数据范围（Data Scope）** — 每个角色可选全部、自定义部门、本部门、本部门及下级或仅本人创建的记录。读写时合并所有角色授予的范围。

### 身份、安全与合规

- **登录与会话** — PostgreSQL 保存原生 Cookie Session，密码使用 Argon2id 哈希。管理员可即时吊销会话，模拟登录（Impersonation）会记录实际操作者。
- **多因素认证与单点登录** — 支持 TOTP、WebAuthn 通行密钥、一次性恢复码和企业 OIDC 单点登录。
- **程序化访问** — 为用户和服务用户（Service Account）签发可撤销的 API Key，按用途限定权限和有效期。
- **数据保护** — AES-256-GCM 将加密字段绑定到记录，盲索引支持等值检索，两者均可轮换密钥。
- **审计与合规** — 审计日志和登录日志只追加写入，可在清理前冷归档。
- **接口与事件** — Redis 提供分级限流与请求幂等控制。出站 Webhook 使用 HMAC-SHA256 签名，校验目标地址以防范 SSRF，并支持失败重放。

### AI Agent 平台与 AI 计量

- **智能体定义** — 在 `/agent/definitions` 为多个智能体分别设置指令、工具和可见角色。子智能体只能在发起人的权限内执行只读任务，委派深度和次数均受限。
- **对话工作台** — 在 `/agent/chat` 切换智能体，或从任意页面打开全局 Copilot 抽屉。两处共享 Copilot 对话，断线后可重放持久化的 SSE 事件，长对话支持上下文压缩。
- **多模态输入** — 上传文档，用视觉模型读取图片和 PDF，转写音频或视频中的语音，也可直接听写消息。
- **模型管理** — 在 `/agent/models` 通过模型连接管理 `llm`、`embedding`、`rerank` 和 `asr` 模型，发现并拉取本地 Ollama 模型，或进行 A/B 测试。在 `/agent/settings` 按用途分配模型并配置语言模型回退链。
- **知识库** — `/agent/knowledge` 结合 PostgreSQL 全文检索和 pgvector 向量检索，可选重排。检索结果同时受部门数据范围和知识库可见角色限制。
- **技能与代码沙箱** — 在 `/agent/skills` 管理按需加载的智能体技能。需要隔离执行脚本时，可自行部署[容器沙箱网关](./services/sandbox-gateway)。
- **MCP 工具源** — 在 `/agent/mcp` 接入远程服务。平台加密保存凭据，支持按用户授权的 OAuth 2.1、SSRF 主机白名单和逐项审核的工具白名单。
- **个人记忆与自动化** — 用户可查看和删除自己的跨对话记忆，在 `/agent/automations` 安排任务，并在通知中心异步处理人工审批（HITL）请求。
- **运行与评测** — 在 `/agent/runs` 查看运行状态与审批记录，接入 Phoenix 或 Langfuse 追踪调用，用离线评测数据集比较模型和提示词。
- **AI 计量** — 计量模块常驻，默认记录请求、词元和模型评测用量。在 `/agent/metering` 查看用量，按全局、部门、用户和智能体四个范围设置配额。
- **业务扩展** — 按 [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) 在独立模块实现业务工具和表单，通过 [`custom-tools.ts`](./apps/api/src/modules/agent/tools/custom-tools.ts) 声明式注册。

### 后台工作台、内容与工程

- **API 契约** — Hono 生成静态 OpenAPI 3.1 契约，用于生成 React Query SDK 和 Scalar 交互文档（`/reference`）。
- **界面与内容** — 后台基于 TanStack Start、React 19 和 Tailwind CSS v4 构建。`@tenson/ui` 封装 shadcn/ui、`@ui-sdk/react` 与 Tiptap 3，提供表格、对话和富文本公告组件。
- **语言与时区** — 后台和 API 支持 `zh-CN`、`en-US`、`ja-JP`。个人时区偏好统一应用于时间显示、日期筛选和导出。
- **文件与 Excel** — 文件保存在私有 S3 存储中，通过附件引用关联记录，可启用 ClamAV 扫描。Excel 导入前整批校验，大批量导出由 BullMQ 异步执行。
- **任务与监控** — 配置定时任务，查看服务器与 Redis 状态。SSE 实时推送公告、导出完成和会话吊销事件。
- **开发工具与文档** — 运行 `pnpm gen:module` 用 Plop 生成全栈模块。[三语官网与文档](https://tenson.dev)使用 Fumadocs 构建，托管在 Cloudflare Pages。

## 系统架构

```mermaid
flowchart TB
  Browser --> Edge["Caddy / Vite Dev Proxy"]
  Edge -->|Pages| Admin["apps/admin · TanStack Start :3000"]
  Edge -->|"/api/* · /doc · /reference"| API["apps/api · Hono :3001"]
  Admin -->|SSR| API
  API -->|Enqueue| Redis["Redis 7 · BullMQ"]
  Redis -->|Dispatch| Worker["Dedicated Worker · apps/api<br/>Scheduled Jobs · Knowledge Indexing<br/>Exports · Mail · Webhooks"]
  API & Worker --> DB["PostgreSQL 17<br/>ltree · pgvector"]
  API & Worker --> Files["S3 / RustFS"]
  API & Worker -.-> Models["LLM Providers / Ollama"]
  API -.-> Tools["MCP Servers<br/>Sandbox Gateway"]
  API -.-> Traces["Phoenix / Langfuse"]
```

生产环境通过 Caddy 分流请求，独立 Worker 消费 BullMQ 队列。本地默认使用 Vite 代理，Worker 在 API 进程内运行。虚线表示可选集成。

- [同源边界 · ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md) — 浏览器通过同源路径访问 API，Admin 服务端渲染也通过 HTTP 读取数据。
- [单租户优先 · ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md) — v0.2.0 采用单租户模型，业务数据读写统一执行数据范围检查。
- [业务无关的通用底座 · ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) — 核心提供通用能力与声明式扩展点，行业逻辑和渠道适配留在下游模块。

## 工作区结构

| 路径                       | 职责                                                                             |
| :------------------------- | :------------------------------------------------------------------------------- |
| `apps/admin`               | TanStack Start 后台、静态路由守卫与智能体工作台                                  |
| `apps/api`                 | Hono OpenAPI 服务、身份认证、授权与 Worker 入口                                  |
| `apps/web`                 | 基于 Fumadocs 和 MDX 的三语官网与文档站                                          |
| `packages/shared`          | 共享 Zod 校验、权限目录、数据范围类型与错误码                                    |
| `packages/db`              | Drizzle ORM 模型、迁移、字段加密与数据范围查询                                   |
| `packages/api-client`      | 基于 OpenAPI 生成的 `openapi-fetch` 与 React Query SDK                           |
| `packages/ui`              | shadcn/ui、`@ui-sdk/react`、Tiptap 3 与 AI 交互组件，遵循[设计系统](./DESIGN.md) |
| `packages/metering`        | AI 用量事件与服务端配额检查                                                      |
| `packages/agent`           | 智能体运行时、客户端、UI 接口与内置技能                                          |
| `services/sandbox-gateway` | 可选的自托管容器代码沙箱网关                                                     |
| `tooling/plop`             | 全栈模块生成器                                                                   |
| `tooling/tsconfig`         | 共享 TypeScript 配置                                                             |
| `docker/`                  | API 与 Admin 多阶段构建 Dockerfile、PostgreSQL 初始化脚本和 Caddy 配置           |
| `ops/`                     | Helm Chart（`ops/helm/tenson`）与备份、恢复脚本                                  |
| `docs/adr/`                | 架构决策记录（ADR-0001 至 ADR-0032，共 31 份）                                   |
| `GLOSSARY.md`              | 统一领域术语与定义                                                               |

## 快速开始

### 本地开发

准备 Node.js 24 LTS（`>= 24.10.0`）、pnpm `11.25.0` 和 Docker Compose。仅在本地处理音视频时需要 FFmpeg（`ffmpeg` 和 `ffprobe`）。在仓库根目录运行以下命令。

```bash
cp .env.example .env && pnpm install
pnpm infra:up
pnpm db:migrate && pnpm db:seed
pnpm dev
```

> [!NOTE]
> 新建的本地开发库默认超级管理员（Super Admin）用户名为 `admin`，密码为 `Aa123456!`。仅限本地开发使用。

### 本地服务

| 服务                              | 地址                            |
| :-------------------------------- | :------------------------------ |
| 后台工作台                        | http://localhost:3000           |
| API 就绪检查                      | http://localhost:3001/readyz    |
| Scalar API 文档                   | http://localhost:3001/reference |
| RustFS 控制台                     | http://localhost:9001           |
| Mailpit 收件箱                    | http://127.0.0.1:18025          |
| 官网与文档（另启 `pnpm dev:web`） | http://localhost:3002/docs      |

启动无需模型密钥。首次对话前，在[模型管理](https://tenson.dev/docs/ai-agent)中启用语言模型，再到 `/agent/settings` 指定默认对话模型。更多环境配置见[本地开发指南](https://tenson.dev/docs/getting-started)。

### 常用命令

```bash
pnpm dev                # 启动后台与 API
pnpm build              # 构建所有工作区
pnpm gen:module         # 生成全栈模块

pnpm db:generate        # 根据 Drizzle 模型生成迁移
pnpm db:migrate         # 执行迁移
pnpm db:seed            # 初始化系统数据并同步权限目录

pnpm check              # 格式、静态分析、架构、类型与翻译检查
pnpm architecture:check # 运行架构测试
pnpm i18n:check         # 校验三语词条与 ICU 占位符
pnpm openapi:check      # 重新生成 SDK 并检查差异
```

| 测试命令                 | 范围与前提                                            |
| :----------------------- | :---------------------------------------------------- |
| `pnpm test:unit`         | 单元、组件和架构测试，无需 Docker                     |
| `pnpm test:integration`  | API 与数据库集成测试，需要 Docker                     |
| `pnpm test`              | 单元和集成测试及仓库检查，需要 Docker                 |
| `pnpm test:build`        | 验证后台与文档站产物，先运行 `pnpm build`             |
| `pnpm test:e2e`          | Playwright 浏览器流程，需要 Chromium 和隔离的测试环境 |
| `pnpm test:scaffold-e2e` | 验证模块生成流程，会临时改动工作区，请单独运行        |

## 生产部署

v0.2.0 在 GHCR 发布 `linux/amd64` 和 `linux/arm64` 双架构镜像。Worker 和数据库迁移复用 API 镜像。

- `ghcr.io/tenson-dev/tenson-api:0.2.0`
- `ghcr.io/tenson-dev/tenson-admin:0.2.0`

首次部署时，在仓库根目录复制配置模板。已有实例请先阅读[版本升级与数据库迁移](https://tenson.dev/docs/deployment/operations)（[仓库版](./apps/web/content/docs/deployment/operations.mdx)）。

```bash
cp .env.production.example .env.production
```

在 `.env.production` 中指定 `API_IMAGE` 和 `ADMIN_IMAGE` 为上述镜像，配置域名、HTTPS 地址、数据库与 Redis 密码、独立密钥和私有 S3 存储。在当前 Shell 导出 `SEED_SUPER_ADMIN_EMAIL` 和 `SEED_SUPER_ADMIN_PASSWORD`，用于创建首位超级管理员。

```bash
pnpm prod:config
docker compose --env-file .env.production -f docker-compose.prod.yml pull api admin
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm migrate
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps \
  --env SEED_SUPER_ADMIN_EMAIL --env SEED_SUPER_ADMIN_PASSWORD \
  api node --conditions=production --enable-source-maps apps/api/dist/scripts/seed.js
pnpm prod:up
```

启动后访问 `APP_URL`，检查 `/livez` 和 `/readyz`。

[部署指南](https://tenson.dev/docs/deployment)（[仓库版](./apps/web/content/docs/deployment/index.mdx)）介绍镜像选择和初始化步骤。集群部署见 [Kubernetes 与 Helm](https://tenson.dev/docs/deployment/kubernetes)，[备份](./ops/backup.sh)与[恢复](./ops/restore.sh)见[运维指南](https://tenson.dev/docs/deployment/operations)。可选的[沙箱网关](./services/sandbox-gateway/README.md)需要独立部署。

## 文档、路线图与架构决策

- [在线文档](https://tenson.dev/docs) · 运行 `pnpm dev:web` 在本地预览
- [产品路线图（#54）](https://github.com/tenson-dev/tenson/issues/54) · [GitHub 里程碑](https://github.com/tenson-dev/tenson/milestones)
- [领域术语表](./GLOSSARY.md) · [设计系统](./DESIGN.md)

<details>
<summary>架构决策记录（ADR-0001 至 ADR-0040，共 39 份）</summary>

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
- [ADR-0033](./docs/adr/0033-knowledge-base-multilingual-fts-parent-child-and-parsers.md) · 知识库多语言全文检索、父子分节与可插拔文档解析器
- [ADR-0034](./docs/adr/0034-web-seo-geo-and-indexation-boundaries.md) · 官网 SEO/GEO 暴露面与跨应用收录边界
- [ADR-0035](./docs/adr/0035-domain-event-registry-and-webhook-ops.md) · 代码优先的领域事件注册表与出站 Webhook 运维
- [ADR-0036](./docs/adr/0036-native-queue-ops-and-storage-prefix-ownership.md) · 脱敏原生 BullMQ 队列运维与声明式存储前缀归属
- [ADR-0037](./docs/adr/0037-squash-merge-conventional-commits-and-changelog.md) · 仅 Squash Merge、Conventional Commits 与更新日志生成流程
- [ADR-0038](./docs/adr/0038-public-docs-ia-and-writing-standards.md) · 公开文档信息架构与编写规范
- [ADR-0039](./docs/adr/0039-access-diagnosis-and-role-matrix-boundaries.md) · 权限诊断与角色矩阵治理边界
- [ADR-0040](./docs/adr/0040-agent-definition-versioning-and-run-evidence.md) · 智能体定义版本化、统一能力绑定与合规运行证据链

</details>

## 贡献、安全与许可

提交 Issue 或 Pull Request 前，请阅读[贡献指南](./CONTRIBUTING.md)与[行为准则](./CODE_OF_CONDUCT.md)。发现安全漏洞时，请按[安全策略](./SECURITY.md)私下报告。

[更新日志](./CHANGELOG.md) · [MIT 许可证](./LICENSE)
