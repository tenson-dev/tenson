# TanStack Admin 演进规格：统一计量与权限原生 Agent 底座

**Status:** draft
**Depends on:** 现有单租户生产基线（`v0.1.0`，Specs 01–09 及后续账号安全、附件、Excel、三语国际化、Webhook 等能力）
**Related ADRs:** ADR-0001, ADR-0002, ADR-0004, ADR-0005, ADR-0006, ADR-0008, ADR-0009, ADR-0011, ADR-0013, ADR-0014, ADR-0016, ADR-0017, ADR-0022

本文档承接 **TanStack Admin（`tanstack-admin`，当前基线 `v0.1.0`）** 现有单租户企业级 RBAC 生产底座，确立「**统一计量与权限原生 Agent 底座**」的演进方案。本阶段新增两个**应用无关、认证解耦、可按需拔插**的核心工作区包：

1. **`packages/metering`（`@workspace/metering`）**：跨业务域（Bearer **API Key** 调用、Excel **Export Job** / 同步导出、**File** 对象存储、AI 调用与评测）的实时硬配额守卫与统一用量账本。
2. **`packages/agent`（`@workspace/agent`）**：基于 **TanStack AI 1.x** 稳定能力构建的权限原生业务 Agent 底座，内置**持久化记忆（Memory）**、**运行时双轨评测器（Evaluators）**、**权限原生 Skills** 与**不可绕过的工具权限铁闸（`onGuardToolCall`）**。

> **研发周期估算**：单人全栈约 **3.5 周**；双人（前端 + 后端）并行约 **2.5 周**。
>
> **ADR 对齐说明**：
>
> - _遵循 ADR-0011（Native Cookie Session & Argon2id）_：认证层以 PostgreSQL 原生 **Session**（`sys_sessions`）、Bearer **API Key**（`sys_api_keys`）与 OIDC **Identity Provider** 为唯一体系，`sys_users.id` 统一为 `TEXT` 主键。
> - _遵循 ADR-0006（单租户优先，独立演进多租户 SaaS）_：本阶段单租户数据库表**不预加多租户列（如 `tenant_id`）与运行时多租户分支**；仅在 `packages/agent` / `packages/metering` 的内存契约接口 `AgentAuthContext` / `MemoryScope` 中保留可选 `tenantId?: string` 类型扩展位，待未来多租户阶段（Spec 10）统一按 RLS 规则扩展表结构与配额维度。
> - _遵循 ADR-0008 ~ ADR-0010（全栈三语国际化）_：所有新增后端错误/提示词条与前端界面文案均同步维护 `zh-CN`、`en-US`、`ja-JP` 并通过 `pnpm i18n:check`。

---

## 一、阶段目标、分层交付策略与严格边界

### 1.1 分层交付策略（守住 PR 审查轻松度）

| 分层                                                                   | 交付范围                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 落位                                                                                                            |
| :--------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- |
| **必选核心**（本阶段全部交付并过 CI 门禁）                             | • **统一计量**：复用并升级 `rate-limiter-flexible`（提升至 `catalog:`，`11.8+`）实时硬配额 + BullMQ 异步账本与日汇总<br>• **权限原生内核**：`defineAgentTool` + `onGuardToolCall` 权限铁闸 + `defineAgentProfile` + 原生 Subagents（`defineAgent`）+ `LazyToolManager` + `resultMetadataSchema`<br>• **原生对话与持久化**：同路径 `POST + GET /api/agents/:agentId/chat`（`chatParamsFromRequest` / `reconstructChat` / `@tanstack/ai-persistence`，通过官方 `runPersistenceConformance`）<br>• **持久化记忆（必选）**：`@tanstack/ai-memory`（内置 Redis 适配器 + 服务端 `MemoryScope` 隔离 + 单 **User** 条数/TTL 裁剪 + 可见记忆管理面板）<br>• **运行时评测器（必选）**：确定性规则校验 + TanStack AI 原生 `decide()` 异步抽样评测 + 人工赞/踩，附带外挂 **Arize Phoenix（单容器默认）** / **Langfuse v6（兼容核验后启用）** 的极薄胶水<br>• **治理中间件**：`withLocks`、`withSkills`（代码源 + RBAC 数据库源）、`withCompaction`、`optimize()`、`toolCache`、`contentGuard`、`onShouldContinue`<br>• **文本与流式结构化活动**：`extract`（含流式 `outputSchema` `partial/final`）、`summarize`<br>• **无头 UI 契约与视觉落位**：`@workspace/agent/ui` 提供 `createChatHook` 强类型 `toolsComponents`/`interruptsComponents` 契约；视觉组件基于现有 `@workspace/ui`（`@ui-sdk/react` + Tailwind CSS v4）原语沉淀至 `packages/ui/src/blocks/`（或兼容 `@workspace/ui` 的独立组件层） | `packages/metering`<br>`packages/agent`（`./server`、`./activities` 文本子集、`./client`、`./ui`、`./testing`） |
| **同包可拔插插槽**（本阶段定死接口与 `exports`，后续独立 PR 按需开启） | • 双向 MCP 与 MCP Apps（`@tanstack/ai-mcp`）<br>• 只读数据分析沙箱（`@tanstack/ai-code-mode`，严禁写工具进入）<br>• 语音/图像/视频/Realtime 多模态活动                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `packages/agent`（`./mcp`、`./code-mode`、`./activities` 多模态子集）                                           |
| **明确不做（Out of Scope）**                                           | • 离线评测数据集表、自研批量回归引擎与对比看板（需要离线实验时直接使用外挂 Phoenix / Langfuse 官方 TS SDK）<br>• `@tanstack/ai-harness`（0.x 实验态，留待 1.0 稳定后作为独立平行包 `packages/agent-harness` 接入）<br>• 自研多厂商 LLM 协议网关（统一对接 OpenRouter 或外挂 New-API / LiteLLM）<br>• 低代码拖拽编排画布 & 传统行业业务打分（工单 CSAT、风控规则引擎、绩效考核）<br>• 厂商私有托管容器技能（Anthropic/OpenAI 托管 Shell）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 不入主仓库                                                                                                      |

---

## 二、Monorepo 扩展与 `packages/agent` 完整目录组织结构

严格遵守「**服务端依赖物理隔离 + 去 `admin` 化命名 + 认证层解耦 + 架构矩阵同步**」红线：

- `packages/*` 与 `apps/api` 中严禁出现任何 `admin` 业务耦合命名，天然适配未来扩展门户、移动端与多租户 SaaS。
- `@workspace/agent` 与 `@workspace/metering` 仅依赖最小契约接口 `AgentAuthContext`（接收 `userId: string`、`deptId: number | null`、`deptPath`、`permissions`、`dataScope`、`impersonatedBy` 及可选 `tenantId?: string` 扩展位），不耦合具体认证实现；在当前仓库中由 `apps/api` 从原生 PostgreSQL Cookie **Session**（`requireAuthContext` + `requireAuthzContext`）或 Bearer **API Key** 鉴权上下文装配。
- `@workspace/agent/ui` 仅提供无头 Hook 与强类型契约，严禁反向依赖 `apps/admin` 或 `@workspace/api-client`。带 Tailwind CSS v4 样式的审批卡片（`hitl-approval-card`）、副驾驶抽屉（`agent-copilot`）、流式 Part 渲染（`agent-stream-parts`）与配额条（`quota-meter`）必须复用 `@workspace/ui`（`@ui-sdk/react` + `shadcn` `ui-sdk-luma`）原语（沉淀至 `packages/ui/src/blocks/` 或兼容 `@workspace/ui` 的消费层组件），严格满足 `oxlint.config.ts` 的禁用原生表单/表格/弹窗标签约束与 `packages/ui/AGENTS.md` 无障碍规范。
- **架构门禁同步**：新增 `packages/metering` 与 `packages/agent` 时，必须同步更新 `tests/architecture/workspaces.ts`（`allowedPackages` 依赖矩阵与 `drizzle-orm` / `ioredis` 归属白名单）和 `docs/agents/architecture-boundaries.md`，且 `package.json` 必须补齐与根目录一致的开源元数据（`version: "0.1.0"`、`license: "MIT"`、`description`、`keywords`、`author`、`homepage`、`bugs`、`repository.directory`），确保 `pnpm architecture:check`（含 `oss-readiness.test.ts`）通过。

### 2.1 Monorepo 增量目录结构

```text
tanstack-admin/
├── packages/
│   ├── metering/                         # 【新增，@workspace/metering，严格仅服务端】统一资源与 AI 实时配额/计量底座
│   │   ├── scripts/build.mjs             # 产物构建脚本（供 node --conditions=production 与 Docker 镜像使用）
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── quota-guard.ts            # 基于 rate-limiter-flexible (11.8+) + ioredis 的原子限流与预算守卫
│   │   │   ├── meter.ts                  # recordUsage()：标准化计量事件发射（异步走 BullMQ）
│   │   │   ├── metrics.ts                # 统一指标枚举（api.requests / export.rows / storage.bytes / ai.* / eval.*）
│   │   │   └── pricing.ts                # 微美元（BIGINT）单价换算辅助
│   │   ├── tests/                        # 真实 Redis 集成测试（Vitest + Testcontainers）
│   │   └── package.json
│   │
│   ├── agent/                            # 【新增，@workspace/agent，多子路径严格隔离】基于 TanStack AI 1.x 的权限原生 Agent 底座
│   │   ├── package.json                  # 显式多子路径 exports（含 types/production/default，无根导出）+ 可选 peerDependencies
│   │   ├── scripts/build.mjs             # 多入口产物构建脚本（含运行时 skills 资产同步）
│   │   ├── skills/                       # 【运行时内置业务 SOP（SKILL.md）】，随 @workspace/agent 产物打包进 API Docker 镜像
│   │   ├── src/
│   │   │   ├── shared/                   # 【内部共享，零 Node/DOM 依赖】
│   │   │   │   ├── context.ts            # AgentAuthContext / AgentScope 契约（认证实现无关，预留可选 tenantId?: string）
│   │   │   │   ├── events.ts             # 自定义 AG-UI 事件类型（审批、配额、导出卡片、compaction:*）
│   │   │   │   ├── feedback.ts           # 人工赞/踩、问题标签与运行时评测载荷 Schema
│   │   │   │   └── errors.ts             # 统一错误码与国际化词条键（无权、配额耗尽、中断冲突、越权 Skill/Memory）
│   │   │   │
│   │   │   ├── server/                   # 【导出 "@workspace/agent/server" — 严格仅服务端】
│   │   │   │   ├── index.ts
│   │   │   │   ├── runtime/
│   │   │   │   │   ├── types.ts          # AgentRuntime 顶层抽象（为未来 packages/agent-harness 留零重构接缝）
│   │   │   │   │   ├── chat-runtime.ts   # v1 实现：封装 POST(chatParamsFromRequest) + GET(reconstructChat) + Subagents
│   │   │   │   │   └── model-provider.ts # 外部聚合网关 / openaiCompatible 模型适配器工厂
│   │   │   │   ├── registry/
│   │   │   │   │   ├── define-profile.ts # defineAgentProfile()（避开上游原生 defineAgent 命名冲突）
│   │   │   │   │   ├── subagents.ts      # 封装 @tanstack/ai 原生 defineAgent() 子代理与 exclusive/handoff 策略
│   │   │   │   │   ├── agent-registry.ts # Agent Profile 注册中心（按 agentId 解析配置）
│   │   │   │   │   └── tool-registry.ts  # 权限裁剪（Profile 白名单 ∩ 用户有效 Permissions）+ LazyToolManager 分层发现
│   │   │   │   ├── tools/
│   │   │   │   │   ├── define-tool.ts    # defineAgentTool()：Runtime Context、PermissionCode、riskLevel、resultMetadataSchema
│   │   │   │   │   └── builtin-tools.ts  # 内置元工具（LazyToolManager 发现桥接）
│   │   │   │   ├── skills/               # 基于 @tanstack/ai-skills 1.x 的权限原生技能层
│   │   │   │   │   ├── index.ts          # 封装 withSkills() 组装，绑定 AgentAuthContext 动态裁剪目录
│   │   │   │   │   ├── sources/
│   │   │   │   │   │   ├── code-source.ts# 封装 staticSkills / inlineSkill / skillDirectory（加载 packages/agent/skills）
│   │   │   │   │   │   └── db-source.ts  # 自定义 SkillSource：读 Drizzle PG，按 PermissionCode 过滤
│   │   │   │   │   └── guard.ts          # 服务端二次拦截越权 load_skill，严禁直接执行未受控 scripts/
│   │   │   │   ├── memory/               # 【必选核心】基于 @tanstack/ai-memory 的跨会话持久化记忆
│   │   │   │   │   ├── index.ts          # 封装 memoryMiddleware + 服务端强制注入 MemoryScope { threadId, userId, tenantId? }
│   │   │   │   │   ├── policy.ts         # 单 User 记忆条数上限、TTL 裁剪策略与用户查看/删除管理服务
│   │   │   │   │   └── adapters/
│   │   │   │   │       └── redis.ts      # 默认封装 @tanstack/ai-memory/redis（复用现有 Redis 7 + 规范前缀，预留 PG/mem0 替换位）
│   │   │   │   ├── evaluators/           # 【必选核心】双轨运行时评测器（零重型自研看板）
│   │   │   │   │   ├── index.ts          # 统一注册与 BullMQ 异步抽样调度入口
│   │   │   │   │   ├── rules.ts          # 确定性规则评测器（Data Scope 合规、PII 脱敏、HITL 采纳度、异步任务终态）
│   │   │   │   │   └── llm-judge.ts      # 基于 TanStack AI 原生 decide()（choice/score/boolean）的异步抽样评测（消耗入 metering）
│   │   │   │   ├── interrupts/
│   │   │   │   │   ├── approval.ts       # 高危写操作 HITL：needsApproval + approvalSchema + editedArgs 二次 Zod 校验
│   │   │   │   │   ├── generic.ts        # 通用结构化中断工厂（表单追问、二次范围确认、多中断批处理）
│   │   │   │   │   └── resume-guard.ts   # 审批人权限复核 + Idempotency-Key 防重放 + onShouldContinue 短路策略
│   │   │   │   ├── persistence/
│   │   │   │   │   ├── adapter.ts        # @tanstack/ai-persistence 完整适配器（threads/runs/messages/interrupts/checkpoints）
│   │   │   │   │   ├── active-run-store.ts # 基于 Redis 的活跃流索引与断线偏移续传（findActiveRun）
│   │   │   │   │   ├── blob-offload.ts   # 超大工具输出快照转存既有对象存储（RustFS / S3，库内只留摘要与对象 Key）
│   │   │   │   │   └── authorize.ts      # reconstructChat 的 threadId 归属与隔离校验
│   │   │   │   ├── middlewares/          # 12 阶段 ChatMiddleware 可组合管道
│   │   │   │   │   ├── compose.ts        # 固定安全顺位组装管道
│   │   │   │   │   ├── locks.ts          # 基于 Redis 的 withLocks()，防同 thread 多端并发竞态
│   │   │   │   │   ├── permission-guard.ts # 【核心铁闸】基于原生 onGuardToolCall，不可绕过拦截服务端与客户端工具
│   │   │   │   │   ├── compaction.ts     # 封装 @tanstack/ai-compaction + optimize()（flatten 工具链，绝不碰 needsApproval）
│   │   │   │   │   ├── tool-cache.ts     # 封装 toolCacheMiddleware（权限/部门路径隔离键，保留 resultMetadata）
│   │   │   │   │   ├── content-guard.ts  # 封装 contentGuardMiddleware（跨 chunk 实时脱敏手机号/密钥/令牌，复用 @workspace/shared 脱敏能力）
│   │   │   │   │   ├── metering.ts       # 桥接 @workspace/metering（请求前配额拦截 + onUsage/defer 异步入账）
│   │   │   │   │   └── audit.ts          # ctx.defer() 投递 BullMQ 写入 sys_audit_logs（含 actor_type / interrupt_id / impersonated_by）
│   │   │   │   └── observability/        # 外挂观测与外部评测平台极薄胶水
│   │   │   │       ├── otel.ts           # OpenInference + OTel（复用现有 @opentelemetry 栈，支持单容器 Phoenix 与可选 Langfuse）
│   │   │   │       └── score-bridge.ts   # 将人工赞/踩与运行时评测结果同步上报至 Phoenix / Langfuse（无配置静默 no-op）
│   │   │   │
│   │   │   ├── mcp/                      # 【导出 "@workspace/agent/mcp" — 可插拔插槽，仅服务端】
│   │   │   │   ├── index.ts
│   │   │   │   ├── client-pool.ts        # 消费外部 MCP：createMCPClient(s)、maxTools/rankTools、资源与 Prompt
│   │   │   │   ├── request-meta.ts       # 受控 _meta 身份透传与 discover 缓存隔离
│   │   │   │   ├── elicitation.ts        # 桥接 MCP 表单/URL 授权中断至统一 Interrupt 通道
│   │   │   │   └── server-bridge.ts      # createMCPServer：将受 RBAC 保护的业务工具对外暴露为 HTTP MCP
│   │   │   │
│   │   │   ├── code-mode/                # 【导出 "@workspace/agent/code-mode" — 可插拔插槽，仅服务端】
│   │   │   │   ├── index.ts
│   │   │   │   ├── create-sandbox.ts     # 封装 @tanstack/ai-code-mode：强制仅允许 riskLevel === 'read' 工具入沙箱
│   │   │   │   ├── drivers.ts            # QuickJS / Node child_process 驱动与远程沙箱扩展位
│   │   │   │   └── snippets.ts           # 复用脚本片段与懒加载 Type Stubs 权限控制
│   │   │   │
│   │   │   ├── activities/               # 【导出 "@workspace/agent/activities" — 仅服务端，非对话单次/多模态能力】
│   │   │   │   ├── index.ts
│   │   │   │   ├── extract.ts            # 【必选】基于 outputSchema 的强类型单次与流式（partial/final）结构化抽取
│   │   │   │   ├── summarize.ts          # 【必选】基于 summarize() 的日志/巡检/工单摘要（供 BullMQ / Scheduled Job 调用）
│   │   │   │   ├── audio.ts              # 【可插拔】generateTranscription / generateSpeech
│   │   │   │   ├── media.ts              # 【可插拔】generateImage / generateVideo + Generation Persistence
│   │   │   │   └── realtime.ts           # 【可插拔】Realtime 语音会话短效 Token 签发
│   │   │   │
│   │   │   ├── client/                   # 【导出 "@workspace/agent/client" — 跨端纯逻辑，零 React 强绑定】
│   │   │   │   ├── index.ts
│   │   │   │   ├── create-client.ts      # createAgentClient() 工厂（SSE 传输、runContext.threadId、credentials: include）
│   │   │   │   ├── feedback.ts           # 人工赞/踩与纠错提交方法
│   │   │   │   ├── client-tools.ts       # 客户端同构工具类型辅助（具体路由工具留在各 apps/* 内部）
│   │   │   │   └── realtime-client.ts    # 【可插拔】RealtimeClient 封装
│   │   │   │
│   │   │   ├── ui/                       # 【导出 "@workspace/agent/ui" — React 无头绑定与强类型组件契约】
│   │   │   │   ├── index.ts
│   │   │   │   ├── create-agent-hook.ts  # 基于 @tanstack/ai-react/ui createChatHook（强类型 toolsComponents/interruptsComponents）
│   │   │   │   ├── part-registry.ts      # 标准化 Part 契约（text/thinking/tool-call/subagent/resultMetadata/load_skill/compaction）
│   │   │   │   ├── interrupt-registry.ts # 统一 HITL 审批与通用表单中断的渲染契约（由 @workspace/ui 视觉组件实现）
│   │   │   │   └── devtools.ts           # 开发环境按需挂载 @tanstack/react-ai-devtools（生产 Tree-shaking 移除）
│   │   │   │
│   │   │   └── testing/                  # 【导出 "@workspace/agent/testing" — 仅测试环境】
│   │   │       ├── index.ts
│   │   │       ├── fake-adapter.ts       # 封装 @tanstack/ai/testing fakeText() 零 Token 脚本化桩
│   │   │       ├── auth-fixtures.ts      # 构造各 Role / 5 级 Data Scope 的 AgentAuthContext 测试夹具
│   │   │       └── assertions.ts         # 断言辅助（onGuardToolCall、Skill 越权、Memory 隔离、Interrupt、Compaction）
│   │   └── tests/                        # 官方契约 + 权限/记忆/评测集成测试
│   │
│   ├── ui/src/blocks/                    # 【增量】基于现有 @workspace/ui 原语沉淀领域无关 Agent 视觉块（agent-copilot / hitl-approval-card / agent-stream-parts / quota-meter）
│   └── db/src/schema/
│       ├── metering.ts                   # 【新增】配额策略表、用量流水表与日汇总表
│       ├── agent.ts                      # 【新增】线程、持久化（runs/messages/interrupts/checkpoints）与技能配置表
│       └── audit-logs.ts                 # 【增量】扩展 actor_type 与 interrupt_id 字段（经 Drizzle 迁移）
│
├── apps/
│   ├── api/src/modules/
│   │   ├── metering/                     # OpenAPIHono：配额策略 CRUD、Department/全局用量统计查询（登记至 app-routes.ts）
│   │   └── agent/                        # 双轨路由：原生 Hono（POST+GET /chat，挂载于 app.ts）+ 极薄 OpenAPIHono（线程/记忆/反馈/技能，登记至 app-routes.ts）
│   └── admin/src/
│       ├── lib/agent-client.ts           # 实例化当前 admin 应用专属客户端（挂载本应用 TanStack Router 跳转等 client-tools）
│       ├── components/
│       │   ├── metering/                 # 配额策略与 Department 用量可视化组件（图表复用 @workspace/ui/blocks/chart）
│       │   └── agent/                    # 业务装配层：副驾驶抽屉、审批卡片、记忆管理面板、接入 command-menu.tsx（Cmd + K）
│       ├── routes/_dashboard/            # 按现有路由树新增配额管理与 Agent 治理页面（复用 AdminPage / ServerDataTable / requirePermission）
│       └── i18n/messages/{zh-CN,en-US,ja-JP}/ # 三语词条同步扩展
├── e2e/                                  # 既有 Playwright E2E 目录，补充 Agent 闭环回归用例
└── .agents/skills/                       # 【既有受保护目录】补充开发期框架 Intent / defineAgentTool 编码指南 SKILL.md
```

### 2.2 `packages/agent/package.json` 导出、元数据与可选依赖规范

无根默认导出，消费端按子路径按需引入，配合 `oxlint` 的 `typescript/consistent-type-imports` 阻断服务端依赖进入前端产物；同时严格遵循仓库 `oss-readiness.test.ts` 的元数据一致性规则与 `node --conditions=production` 条件导出规范：

```json
{
  "name": "@workspace/agent",
  "version": "0.1.0",
  "private": true,
  "description": "Permission-native AI Agent runtime, memory, evaluators, and headless UI bindings for TanStack Admin",
  "keywords": ["agent", "ai", "rbac", "tanstack-ai", "typescript"],
  "homepage": "https://github.com/huanancaoo/tanstack-admin#readme",
  "bugs": {
    "url": "https://github.com/huanancaoo/tanstack-admin/issues"
  },
  "license": "MIT",
  "author": "Alan Cao <huanan.caoo@gmail.com>",
  "repository": {
    "type": "git",
    "url": "https://github.com/huanancaoo/tanstack-admin.git",
    "directory": "packages/agent"
  },
  "type": "module",
  "exports": {
    "./server": {
      "types": "./src/server/index.ts",
      "production": "./dist/server/index.js",
      "default": "./src/server/index.ts"
    },
    "./mcp": {
      "types": "./src/mcp/index.ts",
      "production": "./dist/mcp/index.js",
      "default": "./src/mcp/index.ts"
    },
    "./code-mode": {
      "types": "./src/code-mode/index.ts",
      "production": "./dist/code-mode/index.js",
      "default": "./src/code-mode/index.ts"
    },
    "./activities": {
      "types": "./src/activities/index.ts",
      "production": "./dist/activities/index.js",
      "default": "./src/activities/index.ts"
    },
    "./client": {
      "types": "./src/client/index.ts",
      "production": "./dist/client/index.js",
      "default": "./src/client/index.ts"
    },
    "./ui": {
      "types": "./src/ui/index.ts",
      "production": "./dist/ui/index.js",
      "default": "./src/ui/index.ts"
    },
    "./testing": "./src/testing/index.ts"
  },
  "scripts": {
    "build": "node scripts/build.mjs",
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  },
  "dependencies": {
    "@tanstack/ai": "catalog:",
    "@tanstack/ai-compaction": "catalog:",
    "@tanstack/ai-memory": "catalog:",
    "@tanstack/ai-persistence": "catalog:",
    "@tanstack/ai-skills": "catalog:",
    "zod": "catalog:"
  },
  "peerDependencies": {
    "react": "^19.0.0",
    "@tanstack/ai-react": "^1.0.0",
    "@tanstack/ai-mcp": "^1.0.0",
    "@tanstack/ai-code-mode": "^1.0.0",
    "@tanstack/react-ai-devtools": "^1.0.0"
  },
  "peerDependenciesMeta": {
    "react": { "optional": true },
    "@tanstack/ai-react": { "optional": true },
    "@tanstack/ai-mcp": { "optional": true },
    "@tanstack/ai-code-mode": { "optional": true },
    "@tanstack/react-ai-devtools": { "optional": true }
  }
}
```

> `@workspace/metering` 须遵循同样的开源元数据、`types/production/default` 导出与 `scripts/build.mjs` 规范。同时在 `tests/architecture/workspaces.ts` 中将 `packages/metering`、`packages/agent` 纳入 `allowedPackages` 及 `ioredis` / `drizzle-orm` 归属白名单。

---

## 三、分模块详细开发计划

### 里程碑 6.1：数据库扩展与统一计量配额底座（第 1 周前半）

**目标**：零手写 Redis Lua 脚本落地跨业务域实时硬配额拦截与统一用量账本。

1. **数据表设计（`packages/db/src/schema/metering.ts`）**：
   - 严格对齐主库主键类型与 **ADR-0006**（单租户优先）：引用 **User** 统一为 `TEXT REFERENCES sys_users(id)`，引用 **Department** 统一为 `BIGINT REFERENCES sys_departments(id)`，费用统一 `BIGINT` 微美元（`1 USD = 1,000,000 micro-USD`）；单租户阶段不预加 `organization_id` / `tenant_id` 列：
     - `usage_quotas`：配额策略表，按 `scope_type`（`'global' | 'dept' | 'user' | 'agent'`，未来多租户阶段再扩展 `'tenant'`）+ `scope_id` + `metric_code` 配置窗口限流（RPM / 每日次数）与周期上限（月度微美元预算、存储字节上限、导出行数上限）。
     - `usage_events`：标准化计量流水表，含 `idempotency_key`（唯一约束防重试重复计费）、`metric_code`、`quantity`、`cost_micro_usd`、`dept_id`（`BIGINT`）、`user_id`（`TEXT`）、`api_key_id`（`TEXT`，可空）、`app_id`、`agent_id`、`trace_id`、`metadata (JSONB)`。
     - `usage_daily_rollups`：按天预聚合汇总表，保障 **Department** 与全局用量大盘毫秒级查询。
   - 修改 `packages/db/src/schema/*` 后执行 `pnpm db:generate`，通过独立 `migrate` CLI 执行迁移。
2. **统一计量包（`packages/metering`）**：
   - **实时硬配额拦截（`quota-guard.ts`）**：复用仓库既有 `rate-limiter-flexible`（从 `apps/api` 提升至 `pnpm-workspace.yaml` `catalog:` 并升级至 `^11.8.0`，共用 `ioredis`）实现滑动窗口限流与周期配额原子扣减，不手写自定义 Lua 脚本；超限返回标准 `429 Too Many Requests`（带 `Retry-After`）或 `402 Payment Required`。
   - **Redis 命名空间登记**：配额限流与计量相关 Redis 键前缀统一注册至 `apps/api/src/lib/redis-namespaces.ts`（`REDIS_KEY_PREFIXES` 与 `REDIS_NAMESPACES`），接入既有缓存监控脱敏与治理策略。
   - **异步入账与定时聚合（`meter.ts`）**：热路径通过 `meter.record()` 投递至既有 BullMQ 体系（新增 `metering-ingest` 队列，并纳入 `createBackgroundRuntime` 的有序关闭编排），Worker 批量写 `usage_events` 并由 **Scheduled Job** 滚动汇总 `usage_daily_rollups`。
3. **首批非 AI 业务接入点**：
   - Bearer **API Key** 鉴权链路（`apps/api/src/middlewares/bearer.ts` + `modules/api-keys`）接入 `api.requests` 配额守卫。
   - 既有 Excel 导出流程（`apps/api/src/modules/exports/`，含同步导出与异步 **Export Job**）接入 `export.rows` 配额校验与计量。
   - **File** 存储模块（`apps/api/src/modules/storage/`）上传确认与 `pending_cleanup` -> `cleaned` 清理回收联动 `storage.bytes` **Department** 配额。
4. **控制面接口与前端页（`apps/api/src/modules/metering` & `apps/admin`）**：
   - 走 `OpenAPIHono`（顶层导出契约并注册到 `apps/api/src/app-routes.ts`，通过 `pnpm openapi:check` 同步 `@workspace/api-client`），路由守卫统一使用 `runtime.protect(...)`，查询强制注入 `buildDataScopeFilter` 实现 **Department** 树五级 **Data Scope** 隔离。
   - 在 `apps/admin/src/routes/_dashboard/` 与 `apps/admin/src/components/metering/` 中复用 `<AdminPage>`、`<ServerDataTable>` 与 `@workspace/ui/blocks/chart`（ECharts v6）构建配额管理与 **Department** 用量统计视图，并同步维护三语词条。

---

### 里程碑 6.2：权限原生 Agent 内核、原生持久化、Skills 与持久化记忆（第 1 周后半 – 第 2 周前半）

**目标**：全面采用 TanStack AI 1.x 原生协议、不可绕过权限铁闸、Skills 与持久化记忆，在代码最薄的前提下建成企业级安全内核。

1. **对齐 `@tanstack/ai-persistence`、Skills 与 **Audit Log** 的表结构（`packages/db/src/schema/agent.ts` & `audit-logs.ts`）**：
   - `agent_threads`：业务线程元数据（`id (thread_id)`、`agent_id`、`dept_id (BIGINT REFERENCES sys_departments(id))`、`user_id (TEXT REFERENCES sys_users(id))`、`title`、`runtime_mode` 默认 `'chat'` 预留 `'harness'`、`status`、`created_at`、`updated_at`）。
   - `agent_runs`：对应 persistence `runs` 存储（`run_id`、`thread_id`、`status`、`trace_id`、`started_at`、`finished_at`）；活跃流索引同步存 Redis（前缀登记至 `redis-namespaces.ts`），支撑 `findActiveRun(threadId)` 刷新续传。
   - `agent_messages`：对应 persistence `messages`（含嵌套 `metadata`）与 `compaction` 检查点存储；超大工具输出快照经 `blob-offload.ts` 自动转存既有对象存储（本地 RustFS / 生产 S3 兼容存储），库内只留摘要与对象 Key。
   - `agent_interrupts`：对应 persistence `interrupts` 存储，同时作为 HITL 审批与通用表单中断的审计快照（`interrupt_id`、`thread_id`、`run_id`、`kind`、`tool_call_id`、`tool_name`、`original_args (JSONB)`、`edited_args (JSONB)`、`decision`、`decision_reason`、`approver_id (TEXT REFERENCES sys_users(id))`、`idempotency_key`、`decided_at`）。
   - `agent_skills`：轻量技能配置表（`id`、`slug`、`name`、`description`、`content_md`、`required_permissions (TEXT[])`、`agent_ids (TEXT[])`、`status`、`updated_at`）。
   - `sys_audit_logs` 增量迁移（`packages/db/src/schema/audit-logs.ts`）：新增 `actor_type TEXT NOT NULL DEFAULT 'user'`（约束 `'user' | 'agent'`）与可空 `interrupt_id TEXT`（带部分索引），与现有 `user_id`、`impersonated_by`、`session_id`、`api_key_id`、`payload (jsonb)` 保持一致，同步扩展后端日志查询与前端 **Audit Log** 筛选展示。
2. **工具、Subagents 与运行时 Skills（`packages/agent/src/server/`）**：
   - **`defineAgentTool()`**：封装 TanStack AI `toolDefinition().server()`，强制声明 `permission: PermissionCode`（来自 `@workspace/shared` 的 `PERMISSION_CATALOG`）、`riskLevel: 'read' | 'write' | 'destructive'` 及可选 `resultMetadataSchema`（将下载链接、图表配置、总行数等纯 UI 载荷与模型上下文分离）。非只读工具默认启用 `needsApproval: true` 与 `approvalSchema`。执行函数通过强类型 **`Runtime Context`** 接收 `AgentAuthContext`，**严禁引用 Hono `Context`**，直接复用既有业务 Service。
   - **`defineAgentProfile()` 与原生 Subagents**：主配置函数命名为 `defineAgentProfile()`（避开与 `@tanstack/ai` 原生 `defineAgent()` 撞名）；支持挂载原生 Subagents（`chat({ subagents })`），子代理的 `needsApproval` 自动冒泡到父会话审批并恢复，父级 `RUN_FINISHED.usage` 自动汇总全部子代理 Token。
   - **`ToolRegistry` 与 `LazyToolManager`**：按 **`Profile 白名单 ∩ User 有效 Permissions`**（来源于 **Authorization Snapshot**；API Key 调用则取 **API Key** 显式权限子集）动态裁剪工具集；高频工具 `eager` 常驻，低频模块工具走 `lazy` 发现机制。
   - **运行时权限原生 Skills（`skills/`）**：封装 `@tanstack/ai-skills` 1.x 的 `withSkills()`，同时加载内置技能和已启用的数据库技能，使用 `code-source.ts`（读取 `packages/agent/skills/` 随镜像交付的内置 SOP）与 `db-source.ts`。目录生成与 `load_skill` 响应双次校验 `AgentAuthContext`，**严禁运行时直接执行 Skill 目录内未知本地脚本**。
3. **持久化记忆（`server/memory/` — 必选核心）**：
   - 封装 `@tanstack/ai-memory` 的 `memoryMiddleware`，默认使用 `@tanstack/ai-memory/redis` 适配器复用现有 Redis 7（键前缀登记至 `redis-namespaces.ts` 并标记敏感脱敏），零新增基础设施。
   - **强制服务端 Scope 注入**：`MemoryScope { threadId, userId, tenantId? }` 严格由服务端 `AgentAuthContext` 构造，严禁信任前端传入，利用适配器全字段精确匹配防止跨 **User**（及未来跨 **Tenant**）串记忆。
   - **容量治理与用户透明**：在 `policy.ts` 中施加单 **User** 记忆条数上限与 TTL 裁剪（防止进程内打分内存膨胀），并暴露查询与删除接口供前端「我的记忆」面板管理。
4. **12 阶段中间件固定安全顺位（`middlewares/compose.ts`）**：
   1. `withLocks()`（Redis 分布式锁，防同 `threadId` 多标签页并发竞态）
   2. `meteringMiddleware`（请求前 `quotaGuard` 预算与 RPM/TPM 校验；`onUsage` 经 `ctx.defer()` 异步入账）
   3. `withSkills()`（按 **User** 有效 **Permissions** 渐进式注入 Skill 目录与受控 `load_skill`）
   4. `withCompaction()` + `optimize()`（`clearToolResults` + `evictOldest`/`summarizeOldest` + 工具链 `flatten`，原生保证绝不触碰 `needsApproval` 工具；捕获 `CONTEXT_OVERFLOW_CODE` 自动重试一次）
   5. `memoryMiddleware`（必选：服务端 Scope 隔离的跨会话召回与异步 `defer` 保存）
   6. `permissionGuardMiddleware`（**不可绕过铁闸**：基于原生 **`onGuardToolCall`**，在所有 `onBeforeToolCall` 与 `inputSchema` 校验之后运行，统一拦截服务端工具和发往浏览器的 `.client()` 工具）
   7. `contentGuardMiddleware`（流式跨 chunk 实时脱敏手机号、密钥与令牌，复用 `@workspace/shared` 脱敏规则）
   8. `toolCacheMiddleware`（高频只读工具短效缓存，缓存键强制拼入 `userId` / `deptPath` 及可选 `tenantId`，保留 `resultMetadata`）
   9. `onShouldContinue`（审批类写工具 `resume` 执行成功后可按配置直接结束本轮，省去无意义总结调用）
   10. `auditMiddleware` + `openInferenceMiddleware` + `runtimeEvalMiddleware`（全部通过 `ctx.defer()` 投递 BullMQ，零阻塞流式主路径；与现有 `middlewares/audit.ts` 共用脱敏策略）
5. **原生 `POST + GET` 运行时与双轨路由（`apps/api/src/modules/agent/`）**：
   - **原生对话轨（原生 Hono，仿照 `createQueueBoardRoute` 挂载于 `apps/api/src/app.ts`，复用 `runtime.protect(...)` 与 `AI_ENABLED` 门控）**：
     - `POST /api/agents/:agentId/chat`：通过 `chatParamsFromRequest(request)` 统一解析新消息与 HITL/表单 `resume` 批次 → `resume-guard.ts` 复核权限、Zod 复验 `editedArgs` 与 `Idempotency-Key` 防重放 → 执行 `chat()`（挂 `withPersistence`）→ 返回 `toServerSentEventsResponse(stream)`。
     - `GET /api/agents/:agentId/chat`：委托 `reconstructChat(persistence, request, { authorize })` 自动校验线程归属、拉回历史或无缝重连活跃流。
   - **极薄管理轨（`OpenAPIHono`，顶层导出契约并注册到 `apps/api/src/app-routes.ts`，自动生成 `@workspace/api-client`）**：
     - 线程列表/重命名/删除、人工反馈提交（`POST /api/agents/:agentId/feedback`）、我的记忆查看/删除（`GET/DELETE /api/agents/memories`）、审批审计只读查询与可选 Skill 管理。
   - **Impersonation 防护**：遵循既有治理约定，涉及高危写操作审批或记忆修改的端点在 **Impersonation** 期间按 `blockImpersonation` 约束处理。
6. **非对话单次与流式结构化活动（`packages/agent/src/activities/`）**：
   - 交付 `extract.ts`（支持单次与 `stream: true` 流式 `outputSchema` `partial/final` 对象输出）与 `summarize.ts`（供 BullMQ / **Scheduled Job** 定时巡检生成日报），统一接入 `@workspace/metering` 与 OTel。

---

### 里程碑 6.3：双轨运行时评测器与外挂可观测平台（第 2 周后半）

**目标**：无需自建重型评测平台，以“内置双轨运行时评测器 + 极薄外挂观测胶水”实现开箱即用的生产质量监控闭环。

1. **内置双轨运行时评测器（`packages/agent/src/server/evaluators/` — 必选核心）**：
   - **确定性规则评测器（`rules.ts`，100% 全量异步执行，零大模型成本）**：
     - `approval_outcome`：HITL 审批采纳度（直接批准 = `1`、改参后批准 = `0.5`、拒绝 = `0`）。
     - `runtime_guard_pass`：`onGuardToolCall` 拦截、Skill 越权尝试、PII 脱敏改写及 **Data Scope** 边界合规检查。
     - `task_execution_success`：Agent 派发的 BullMQ 异步任务（如 **Export Job**）终态成败。
   - **轻量模型裁判评测器（`llm-judge.ts`，按抽样率异步执行）**：
     - 模型管理的评估场景保存 `evaluation.samplePercent`（整数 0–100，默认 10）。每轮开始时读取，0 只关闭模型抽样，规则评估不变。
     - 直接复用 TanStack AI 原生 **`decide()`** 原语（`choice()` / `score()` / `boolean()`），经 `ctx.defer()` → BullMQ 异步抽样评估回复相关性与工具选择合理性。
     - 强制标记 `skipEval: true` 防递归循环，裁判本身的 Token 消耗（`result.meta`）自动计入 `@workspace/metering` 下的 `eval.judge` 预算分类。
2. **外挂可观测与评测平台胶水（`observability/`）**：
   - **默认本地轻量推荐 — Arize Phoenix**：单容器直连现有 PostgreSQL 17（无需 ClickHouse），原生支持 OpenInference OTLP HTTP 上报，与仓库现有 `@opentelemetry/sdk-node@^0.302.0` 栈无版本冲突，并配套成熟 TS SDK（`@arizeai/phoenix-evals` / `@arizeai/phoenix-client`）。
   - **云端/完整自托管可选方案 — Langfuse v6**：严格使用作用域包 `@langfuse/otel` + `@langfuse/tracing` + `@langfuse/client`（严禁安装已废弃的 `langfuse`），支持 `discoverSkills` + `propagateAttributes({ attachSkills: true })` 自动归因 `SKILL.md` 命中效果；未配置观测 Key 时完全静默为 no-op。
     - > **OTel 版本兼容性核验项**：当前 `apps/api` 与 `pnpm-workspace.yaml` 已使用 `@opentelemetry/sdk-node@^0.302.0`、`@opentelemetry/exporter-*-otlp-http@^0.302.0`、`@opentelemetry/resources@^3.1.2`。启用 `@langfuse/otel` 前必须验证其与 OTel `0.302.x` 的兼容性；若存在上游不兼容，优先采用标准 OTLP HTTP 直连 Langfuse OTLP 端点，避免盲目降级破坏现有 `apps/api/src/lib/observability.ts` 追踪与指标链路。
   - 人工赞/踩反馈与内置运行时评测结果通过 `score-bridge.ts` 同步回传至对应平台（或落入结构化 Pino 日志），无需自建评分表。

---

### 里程碑 6.4：跨端客户端、无头 UI 契约与 3 个示范场景（第 3 周前半）

**目标**：交付零冗余封装的跨端客户端与强类型无头 UI 绑定，在 `apps/admin` 中结合 `@workspace/ui` 落地 3 个开箱亮点场景。

1. **跨端客户端与无头 UI 绑定（`packages/agent/src/{client,ui}/`）**：
   - `@workspace/agent/client` 导出 `createAgentClient({ baseUrl, agentId, clientTools })`，统一构建 `fetchServerSentEvents('/api/agents/:agentId/chat', { credentials: 'include' })`（遵循最新 `runContext.threadId` 连接适配器契约）与 `submitFeedback()`。
   - `@workspace/agent/ui` 基于 `@tanstack/ai-react/ui` 的 `createChatHook` 封装应用无关绑定（自动开启 `persistence: true`，并满足编译期强类型 `toolsComponents` / `interruptsComponents` 约束），暴露标准化 Part / Interrupt 契约及开发期 `@tanstack/react-ai-devtools`。
2. **`apps/admin` 接入与 `@workspace/ui` 视觉装配**：
   - 在 `apps/admin/src/lib/agent-client.ts` 实例化客户端，注册本应用专属的 `.client()` 同构工具（联动 TanStack Router 强类型 URL Search Params，复用 `defineTableSearch` 约束）。
   - 在 `packages/ui/src/blocks/` 沉淀领域无关视觉区块（`agent-copilot`、`hitl-approval-card`、`agent-stream-parts`、`quota-meter`），严格使用 `@workspace/ui` 原语并遵守 `packages/ui/AGENTS.md`（圆角、无障碍、`ScrollArea`、Locale 继承）与 `oxlint.config.ts`；在 `apps/admin/src/components/agent/` 装配业务状态，与既有 `Cmd + K` 全局命令面板（`apps/admin/src/components/command-menu.tsx`，基于 `@workspace/ui/components/command` + `@ui-sdk/react/shortcuts`）打通，并在抽屉顶栏提供「我的记忆」管理入口。
   - 遵循单页无冗余展示原则与三语国际化规范，面向业务操作者的文案不暴露底层技术名词（Redis、ltree、BullMQ、SSE 等）。
3. **3 个内置闭环示范场景（直接用于开源 README 演示）**：
   - **场景 A（业务 SOP Skill + **Data Scope** 查询 + `resultMetadata` 异步导出卡片）**：**User** 提问“按部门合规规范查近 7 天已封禁用户并导出 Excel” → 按需 `load_skill` 加载内置 `dept-audit-export` SOP → 过 `buildDataScopeFilter` 查询并校验 `export.rows` 配额 → 派发既有 **Export Job**（BullMQ 生成工作簿上传 RustFS / S3）→ 下载卡片载荷写入 `resultMetadata`（不占上下文 Token）并通过既有 `modules/events`（`eventHub` -> `/api/events/stream` SSE 的 `export.completed` 事件）推送完成通知。
   - **场景 B（通用表单追问 + 高危写操作 HITL 审批 + **Audit Log** 与评测闭环）**：**User** 说“处理一下张三的异常用户状态” → 触发通用中断追问处置范围 → 命中 `needsApproval` 产生 HITL 审批卡片 → 管理员核对/微调参数点击批准（走原生 `resume` + `onShouldContinue`）→ 执行写库、异步上报 `approval_outcome` 运行时评测分、写入带 `actor_type = 'agent'` 与 `interrupt_id` 的 `sys_audit_logs`。
   - **场景 C（同构客户端工具 + 流式结构化预览 + 跨会话记忆与压缩）**：**User** 说“带我去看我常看的那个部门的异常用户” → 从 `@tanstack/ai-memory` 召回该 **User** 的常用 **Department** 偏好 → 触发 `.client()` 工具自动导航并填入强类型 URL Search Params；多轮大数据分析时自动触发 `withCompaction()` / `optimize()`，刷新页面通过 `GET /api/agents/:agentId/chat` 完整恢复历史。

---

### 里程碑 6.5：官方契约测试、零 Token 安全矩阵与 Intent DX（第 3 周后半）

**目标**：在**零消耗真实大模型 Token** 的前提下，将持久化契约、权限铁闸、记忆隔离、Skills 边界与配额全部纳入既有 CI 门禁。

1. **官方持久化契约测试**：
   - 在 `packages/agent/tests/` 的 Vitest 5 + Testcontainers 套件中直接运行 `@tanstack/ai-persistence/testkit` 官方导出的 **`runPersistenceConformance()`**，100% 校验 Drizzle + Redis 适配器的消息、嵌套 `metadata`、中断与检查点读写一致性。
2. **零 Token 安全与功能集成测试（`fakeText()` + Testcontainers）**：
   - **`onGuardToolCall` 铁闸测试**：验证无权工具既不会出现在裁剪后的 Schema 中，即便强制伪造服务端或 `.client()` 工具调用也会被 `onGuardToolCall` 拦截。
   - **5 级 **Data Scope** 零越权**：提示词诱导查询跨 **Department** 数据时，数据库层按 `ltree` 严格返回 0 行。
   - **持久化记忆隔离**：验证 **User** A 写入的 Redis 记忆对 **User** B 不可见，且超出条数上限时正确裁剪。
   - **Skills 权限边界**：普通 **Role** 在目录中看不到高权限 Skill，强猜名称调用 `load_skill` 被 `skills/guard.ts` 拒绝。
   - **持久化归属与并发锁**：跨 **User** 请求 `GET /api/agents/:agentId/chat?threadId=...` 被 `authorize` 拒绝；并发对同一 `threadId` 发起双请求验证 `withLocks()` 串行保护。
   - **原生 `interrupts/resume`、Compaction 与评测器**：未批准前绝不写库、非法 `editedArgs` 被 Zod 拦截、重放 `Idempotency-Key` 仅执行一次；超长上下文触发 `withCompaction()` 不丢前端历史；验证规则评测器与 `decide()` 桩评测正常触发并计费。
   - **实时配额、脱敏与审计**：`vi.useFakeTimers()` + 真实 Redis 验证 `rate-limiter-flexible` 返回 `429`/`402`；验证流式手机号/密钥脱敏与 `sys_audit_logs` 落库。
3. **前端组件、E2E 与开关验证**：
   - **Vitest 5 + `happy-dom` + `@testing-library/react` + MSW 3 / `openapi-msw`**（对齐 `apps/admin/AGENTS.md`）：在 `apps/admin/tests/components/` 测试 `createChatHook` 强类型组件渲染、审批 Diff 参数修订、通用表单中断、「我的记忆」删除与赞/踩反馈；通用无领域视觉块测试归 `packages/ui/tests/blocks/`。
   - **Playwright E2E（根目录 `e2e/`）**：通过 `pnpm --filter api dev:e2e`（启用 `fakeText()` 桩模式）与 `pnpm --filter admin dev` 启动同源栈（`http://localhost:3000`），跑通“加载 Skill → 刷新页面验证 `GET /api/agents/:agentId/chat` 自动恢复 → 审批批准续跑 → **Audit Log** 页核验记录”闭环。
   - **关闭开关验证**：CI 验证 `AI_ENABLED=false` 时后端不挂 Agent 路由、前端隐藏入口、既有全量测试与 `pnpm check` 100% 通过。
   - **开发期 Intent DX**：配置 **TanStack Intent** 加载 `@tanstack/ai` / `@tanstack/ai-persistence` / `@tanstack/ai-skills` / `@tanstack/ai-memory` 官方开发期 `SKILL.md`，并在既有受保护目录 `.agents/skills/` 补充本框架规范（新增模块、Excel 导入导出、`defineAgentTool`），防止 AI 编码助手写出过时 `0.x` 代码。

---

## 四、现有工程配置的最小增量变更清单

本阶段**不强制新增常驻基础设施容器**，仅对工程配置做轻量增补：

| 配置文件                                                                          | 增量变更要点                                                                                                                                                                                                                                                                                                                                     | 作用说明                                                                                   |
| :-------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **`pnpm-workspace.yaml`**                                                         | 在 `catalog` 中新增 `@tanstack/ai`、`@tanstack/ai-react`、`@tanstack/ai-persistence`、`@tanstack/ai-compaction`、`@tanstack/ai-memory`、`@tanstack/ai-skills`，并将既有 `rate-limiter-flexible` 从 `apps/api` 提升至 `catalog`（`^11.8.0`）；核验 Langfuse v6 与既有 `@opentelemetry/sdk-node@^0.302.0` 的兼容性（默认走 Phoenix OTLP 无需降级） | 锁定前后端 AG-UI 协议主版本一致，遵守多包共用依赖强制走 `catalog:` 的架构规则              |
| **`tests/architecture/workspaces.ts` & `docs/agents/architecture-boundaries.md`** | 在 `allowedPackages` 登记 `packages/metering` 与 `packages/agent`，放行两包按边界使用 `ioredis` / `drizzle-orm`（服务端入口），保持前端零服务端依赖泄漏检查                                                                                                                                                                                      | 保证 `pnpm architecture:check` 与单向依赖图保持唯一真相                                    |
| **`docker/caddy/Caddyfile.prod`**                                                 | 参照既有 `/api/events/stream*` 区块，为 `/api/agents/*/chat*`（覆盖 `POST` 对话与 `GET` 断点续流）配置 `flush_interval -1` 与 `transport http { read_timeout 300s }`（本地开发已由 `apps/admin/vite.config.ts` 的 `:3000` -> `127.0.0.1:3001` 同源代理转发 `/api`）                                                                              | 复用既有 SSE 防缓冲策略并兼容深度推理模型的长首字等待                                      |
| **`docker-compose.yml` & `docker-compose.prod.yml`**                              | 以 `profiles: ['ai-obs']` 新增可选观测栈：**默认提供单容器 Arize Phoenix（直连现有 PG 17）**，并列提供可选 Langfuse 模板；生产编排同步遵守硬化锚点（`read_only`、`cap_drop` 等）                                                                                                                                                                 | 默认 `pnpm infra:up` 零额外内存占用；按需执行 `docker compose --profile ai-obs up -d` 启动 |
| **`docker/api.Dockerfile` & `docker/admin.Dockerfile`**                           | 将 `@workspace/metering`、`@workspace/agent` 的构建、prod-deps、`dist/` 及 `packages/agent/skills/` 运行时 SOP 文件纳入 `turbo prune` 多阶段镜像拷贝                                                                                                                                                                                             | 确保生产镜像以 `node --conditions=production` 正常加载新包与内置业务 SOP                   |
| **`.env.example`、`.env.production.example` & `apps/api/src/env.ts`**             | 新增 `AI_ENABLED=false`（模型、服务配置和各场景的选择由模型管理维护）、`METERING_ENABLED=true`、`PHOENIX_COLLECTOR_ENDPOINT` 及可选 `LANGFUSE_*`；前端能力开关优先由 `/api/auth-config` 下发（或配套 `VITE_AI_ENABLED=false`），纳入 `apps/api/src/env.ts` 按角色解析器                                                                          | 默认静默关闭 AI，不劝退纯 RBAC 中后台用户；模型统一走外部聚合网关                          |
| **`apps/api/src/lib/redis-namespaces.ts`**                                        | 注册 metering 配额、agent 分布式锁、活跃流索引、工具缓存与持久化记忆的 Redis 键前缀及脱敏策略                                                                                                                                                                                                                                                    | 满足 `apps/api/AGENTS.md` 强制命名空间治理与缓存监控安全规范                               |
| **`turbo.json` & `.github/workflows/ci.yml`**                                     | 将 `@workspace/metering` 与 `@workspace/agent` 纳入 `build` / `typecheck` / `test` DAG（如引入 `VITE_AI_ENABLED` 则登记进 `build.env`）；沿用现有 **Node.js 24 LTS（`>= 24.10.0`）** CI 流水线、OpenAPI 零漂移门禁与 `pnpm check`                                                                                                                | 自动保障类型、契约、三语词条、构建产物与镜像扫描全链路绿灯                                 |

---

## 五、全仓测试矩阵补充与阶段验收标准（DoD）

### 5.1 新增测试落位

| Workspace 包 / 目录     | 测试层级                      | 工具组合                                                                  | 核心验证点                                                                                                                                                                   |
| :---------------------- | :---------------------------- | :------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/metering`** | 真实 Redis 集成测试           | Vitest 5 + Testcontainers (Redis 7) + `vi.useFakeTimers()`                | 滑动窗口 RPM、月预算封顶、多维度配额隔离与并发原子性                                                                                                                         |
| **`packages/agent`**    | 官方契约 + 权限/记忆/评测集成 | Vitest 5 + `runPersistenceConformance()` + `fakeText()` + Testcontainers  | 持久化一致性、`onGuardToolCall` 铁闸、5 级 **Data Scope**、`withSkills` 越权、Redis `MemoryScope` 隔离、`withCompaction`/`optimize()`、`withLocks`、规则与 `decide()` 评测器 |
| **`packages/ui`**       | 无领域视觉块组件测试          | Vitest 5 + Node SSR (`renderToStaticMarkup`) + `happy-dom`                | `agent-copilot`、`hitl-approval-card`、`agent-stream-parts`、`quota-meter` 的 SSR、三语 Locale 与无障碍属性                                                                  |
| **`apps/api`**          | 路由与流式协议测试            | Vitest 5 + Hono `app.request()` + Testcontainers                          | `POST/GET /api/agents/:agentId/chat` 协议、跨 **User** `reconstructChat` 拦截、401/403/429 边界、审批幂等、**Impersonation** 限制与 `sys_audit_logs` 落库                    |
| **`apps/admin`**        | 消费端组件与交互测试          | Vitest 5 + `happy-dom` + `@testing-library/react` + MSW 3 / `openapi-msw` | `createChatHook` 强类型 Part/Interrupt 渲染、流式 `outputSchema` 预览、记忆管理面板、赞/踩反馈与 `AI_ENABLED=false` 隐藏逻辑                                                 |
| **`e2e/`**              | 端到端回归                    | Playwright（CI 挂载 `fakeText` 桩模式，同源 `http://localhost:3000`）     | Skill 触发查数导出 + 刷新页面历史恢复 + 通用中断与 HITL 审批 + **Audit Log** 页溯源                                                                                          |

### 5.2 阶段验收标准（DoD — 发布门禁）

- **隔离与洁净度**：运行 `pnpm check`、`pnpm openapi:check`、`pnpm build`、`pnpm test:build`、`pnpm test` 全部绿灯；检查 `apps/admin` 生产构建产物，零泄漏 `@workspace/agent/server`、`@workspace/metering`、`ioredis`、任何模型 Key 或 DevTools 代码；全仓 `packages/*` 无 `admin` 耦合命名；认证层仅通过 `AgentAuthContext` 对接；三语词条无缺漏。
- **安全零越权**：`runPersistenceConformance()` 与 Testcontainers 安全矩阵 100% 绿灯，验证 `onGuardToolCall` 不可绕过、跨 **Department** 提示词无法绕过 `buildDataScopeFilter`、跨 **User** 无法通过 `GET /api/agents/:agentId/chat` 恢复他人会话或读取他人记忆、无权 **User** 无法发现或加载受限 Tool / Skill、未批准的高危写操作无法触达数据库。
- **原生流式、续传与长对话稳健性**：经生产 Caddy（`docker/caddy/Caddyfile.prod`）与本地 Vite 代理（`http://localhost:3000`）发起对话打字机流无缓冲积压；生成中途刷新浏览器可通过 `GET /api/agents/:agentId/chat` 自动恢复上下文与活跃流；多轮大工具返回自动触发 `withCompaction()` / `optimize()` 不溢出；点击停止通过 `AbortSignal` 立即中止上游计费。
- **计量、记忆与评测闭环**：超额触发准确返回 `429`/`402`；跨会话记忆可召回且支持 **User** 在界面查看/删除；运行时规则评测与 `decide()` 抽样评测异步正常执行且成本入账；开启可选观测 Profile 后，Phoenix / Langfuse 完整呈现 Trace、Token 成本、Skill 归因、赞/踩反馈及运行时得分；关闭观测 Key 时系统零报错静默降级。
- **优雅停机与零侵入开关**：新增流式连接与 `ctx.defer()` BullMQ 审计/计量/评测队列接入既有 `createBackgroundRuntime` 停机排空编排（受 `SHUTDOWN_DRAIN_DELAY_MS` 与 `SHUTDOWN_TIMEOUT_MS` 管控）；`AI_ENABLED=false` 时纯后台体验与既有测试零受影响。

---

## 六、贯穿本阶段的 5 条架构防线

1. **全面复用原生协议，绝不自造第二套对话状态机**：历史拉取、断点续传、HITL 审批、通用表单追问与多子代理全部跑在 TanStack AI 原生 `POST + GET /chat`、`@tanstack/ai-persistence`、`interrupts/resume` 与 `defineAgent` 通道上，最大限度压低维护与升级摩擦。
2. **`onGuardToolCall` + Skills 边界双锁**：所有服务端与客户端工具强制过 `onGuardToolCall` 不可绕过权限铁闸；`@tanstack/ai-skills` 只管业务 SOP 渐进式披露，严禁运行时直接执行未知本地脚本；未来 `./code-mode` 亦严格限定仅允许 `riskLevel === 'read'` 工具进入。
3. **记忆与评测“必选但不重型”**：持久化记忆默认复用现有 Redis 7 并严格由服务端绑定 `MemoryScope`；运行时评测器采用“规则 + 原生 `decide()` 异步抽样 + 外挂 Phoenix/Langfuse”双层收口，既保证生产质量闭环，又杜绝自研重型评测看板。
4. **为 `packages/agent-harness` 与可插拔子路径守住零重构接缝**：工具只认 `AgentAuthContext`（不碰 HTTP `Context`），路由只认 `AgentRuntime`，表结构原生支持挂起与检查点，`./mcp`、`./code-mode` 与多模态 `./activities` 通过可选 `peerDependencies` 物理隔离。
5. **纯后台用户零负担防线**：默认 `.env.example` 关闭 `AI_ENABLED=false`，`@workspace/agent` 与 `@workspace/metering` 通过中间件松耦合注入；删掉 `packages/agent` 后依然是一套干净、生产级的现代 TypeScript RBAC 中后台与统一配额底座。
