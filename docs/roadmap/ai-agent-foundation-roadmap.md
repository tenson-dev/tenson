# AI Agent 通用底座后续演进路线图

本文档记录 **Tenson** 在完成 AI Agent 基础平台首版发布后，面向通用企业开发底座的后续迭代规划。所有规划均严格遵循 [ADR-0028（业务无关的通用开发底座边界）](../adr/0028-business-agnostic-foundation-boundary.md)：核心仓只沉淀可复用的基础设施、治理原语与声明式扩展接口，不硬编码特定垂直行业逻辑或第三方专有通道。

> 术语遵循根目录 [GLOSSARY.md](../../GLOSSARY.md)。当前版本已落地能力与已知边界见 [CHANGELOG.md](../../CHANGELOG.md) 及文档站 `ai-agent.mdx` / `agent-runs.mdx` / `downstream-customization.mdx`。

---

## 演进原则

1. **底座保持业务无关**：优先抽象可插拔接口与中间件扩展点，而非在 `packages/*` 或核心 API 中强绑定特定供应商引擎或垂直业务流程。
2. **向后兼容与渐进增强**：所有新增能力默认保持可选或可降级，不破坏既有单租户部署、**Permission** 契约与 **Data Scope** 安全边界。
3. **按真实复用度分阶段推进**：优先解决高频通用痛点（RAG 检索质量、配置回滚、开发者扩展效率、安全护栏钩子），跨组织协作与重型生态能力随实际需求渐进落地。

---

## 阶段一（vNext + 1）：高频通用痛点与开发者体验增强

本阶段改动面集中、通用度最高，对所有基于 **Tenson** 二次开发的团队均有直接收益。

### 1.1 Knowledge Base 检索质量与可插拔解析管线

- **现状边界**：
  - 全文检索基于 PostgreSQL 默认 `simple` 分词，中文等无空格语种的关键词召回能力较弱（目前主要依赖向量相似度与 Rerank）。
  - 文档切片采用固定字符滑动窗口（`apps/api/src/modules/agent/knowledge/chunks.ts`），缺少标题/章节语义分块与表格结构保真。
  - 入库解析仅提取文件内嵌文本，纯扫描版 PDF 暂不支持 OCR。
- **迭代内容**：
  - **多语言全文检索增强**：支持按部署环境选择更优分词策略（如 `pg_bigm` / `pgroonga` 或自定义分词配置），提升中文与混合语种的 RRF 混合检索质量。
  - **结构感知分块与父子块召回**：对 Markdown / DOCX / PDF 标题层级与表格做结构感知切片，支持按父段落/小节上下文返回引用片段。
  - **可插拔文档解析与 OCR 适配器接口**：在核心层定义标准的文档解析接口（输入 `File` 流，输出结构化文本块与页码/位置元数据），默认保留零外部依赖的内置文本解析器，允许下游按需接入 MinerU、PaddleOCR 或云 OCR 服务。
- **主要触达点**：`apps/api/src/modules/agent/knowledge/`、`apps/api/src/modules/agent/attachments/documents.ts`、`packages/db/src/schema/knowledge.ts`。

### 1.2 Agent Definition 版本管理与一键回滚

- **现状边界**：`agent_definitions` 直接原地更新 `systemPrompt`、模型配置与工具绑定，缺少草稿态隔离与历史版本回滚能力。
- **迭代内容**：
  - 新增 `agent_definition_versions` 版本快照表，记录每次发布的提示词、模型配置、工具/技能/MCP/知识库绑定与发布说明。
  - 支持草稿保存、版本列表与差异对比（Diff）、以及一键回滚到历史稳定版本。
  - 与 **Evaluation Dataset** 离线评测批次关联，记录评测对应的定义版本，便于发版前客观对比。
- **主要触达点**：`packages/db/src/schema/agent.ts`、`apps/api/src/modules/agent/definitions/`、`apps/admin/src/routes/_dashboard/agent/definitions.tsx`。

### 1.3 脚手架（`pnpm gen:module`）联动 Agent 工具骨架

- **现状边界**：下游可通过 `apps/api/src/modules/agent/custom-tools.ts` 零冲突注册业务工具，但工具样板仍需手动编写。
- **迭代内容**：
  - 为 `pnpm gen:module`（`tooling/plop/`）增加可选开关（例如 `--with-agent-tools`），生成标准业务模块时同步生成 `apps/api/src/modules/<module>/agent-tools.ts`（含 `defineAgentTool`、**Data Scope** 复用与单测骨架）。
  - 自动在 `apps/api/src/modules/agent/custom-tools.ts` 追加一行注册声明，实现业务 CRUD 模块与 Agent 能力一键联动。
- **主要触达点**：`tooling/plop/scaffolder.ts`、`tooling/plop/templates/`、`tooling/plop/wiring.ts`。

### 1.4 可插拔 Input / Output Guardrails 中间件钩子

- **现状边界**：`packages/agent` 内置基于正则的敏感凭据与手机号脱敏，以及严格的 RBAC / **Data Scope** 工具守卫，但缺少标准化的外部安全护栏接入点。
- **迭代内容**：
  - 在 `@tenson/agent/server` 暴露声明式 `AgentGuardrail` 中间件钩子（覆盖用户输入前置审查、工具结果/RAG 片段间接注入检查、模型输出后置审查与统一拦截响应协议）。
  - 核心仓保持轻量且不内置特定风控厂商 SDK，下游可按合规要求无缝挂载自研规则库或第三方审核模型，并统一记入 **Audit Log** 与可观测性指标。
- **主要触达点**：`packages/agent/src/server/middleware.ts`、`packages/agent/src/server/runtime.ts`。

---

## 阶段二（vNext + 2）：组织级协作治理与端到端质量保障

本阶段面向多角色协同、高合规要求与跨系统联动场景。

### 2.1 跨人 / 按角色路由的 HITL 审批流（职责分离 SoD）

- **现状边界**：当前 `approvalScope`（`apps/api/src/modules/agent/approvals/service.ts`）限定仅由对话发起人或自动化所有者本人确认。
- **迭代内容**：
  - 在工具策略或 **Agent Definition** 中支持声明审批人路由策略（本人确认 / 指定 **Role** / 发起人所属 **Department** 审批角色）。
  - 支持在 **Notification Center** 接收指派给自己的待审批事项，支持审批转交与基础的多人/多级签核，并全程强制校验实时 **Authorization Snapshot** 与 **Data Scope**，保留完整审计链路。
- **主要触达点**：`packages/db/src/schema/agent.ts`（`agent_interrupts`）、`apps/api/src/modules/agent/approvals/`、`apps/admin/` 通知中心与 `/agent/runs`。

### 2.2 事件驱动的 Agent Automation 触发器

- **现状边界**：**Agent Automation** 目前支持 `cron` 周期调度与 `once` 一次性定时触发。
- **迭代内容**：
  - 在既有 `agent_automations` 模型上扩展事件触发类型（系统内部领域事件或受签名校验的入站 Webhook），沿用现有的受限权限模式（`read_only` / `confirm` / `auto_write`）、防重入策略、**AI Metering** 配额与连续失败自动熔断机制。
  - 增加去重键（Idempotency / Cooldown）与限频保护，防止事件风暴引发配额失控。
- **主要触达点**：`packages/db/src/schema/agent.ts`、`apps/api/src/modules/agent/automations/`、`apps/api/src/modules/events/`。

### 2.3 端到端工具与 RAG 离线回归评测

- **现状边界**：**Evaluation Dataset** 离线评测当前仅执行单轮纯文本模型对比，不加载业务工具、知识库检索、子智能体委派或记忆。
- **迭代内容**：
  - 支持为评测集选择评测模式：纯文本模式（现有）或只读沙盒模拟模式（启用只读 Tools 与绑定 **Knowledge Base**，禁止写副作用）。
  - 增加工具调用轨迹断言（预期调用的工具名与关键参数校验）及 RAG 检索质量指标（命中来源文档、上下文相关性与忠实度评估）。
- **主要触达点**：`apps/api/src/modules/agent/evaluations/`、`packages/agent/src/server/evaluators/`、`packages/db/src/schema/agent.ts`。

### 2.4 标准化对外能力出口（可选独立模块 / 包）

- **现状边界**：目前 Agent 能力主要通过 Admin 内置工作台、Copilot 抽屉及私有聊天接口访问。
- **迭代内容**：
  - 提供可选的 OpenAI-Compatible API 出口（基于现有 **API Key** / **Service Account** 鉴权、**Data Scope** 与 **AI Metering**），方便企业内部其他系统统一调用受治理的 Agent 与知识库。
  - 提供轻量化、可嵌入第三方前端页面的独立 Chat Widget 封装（复用 `@tenson/agent/client` 与 `@tenson/agent/ui`）。
- **主要触达点**：新增可选 API 路由或独立工作区包（保持核心默认关闭）。

---

## 阶段三（按社区与真实落地反馈决定，避免提前过度设计）

以下能力复杂度或运维耦合度较高，仅在有明确下游诉求时以独立扩展包或大版本形式推进，不侵入核心基础包：

1. **外部 IM 渠道适配扩展包（飞书 / 企业微信 / 钉钉 / Slack）**
   - 以独立可选适配包或外部 **MCP Tool Source** / **Outbound Webhook** 桥接形态交付，支持消息对话与交互式审批卡片回调，不把各家 IM 协议栈硬编码进核心 `apps/api`。
2. **外部知识源增量同步连接器**
   - 基于可插拔同步协议，按需支持从 Git 仓库、对象存储目录、Confluence / Notion / 飞书文档等外部来源定时同步文档至 **Knowledge Base**。
3. **部门 / 组织级共享 Agent Memory**
   - 在现有个人隔离的 **Agent Memory** 之外，探索经管理员审核发布、按 **Department** 与 **Role** 可见的共享知识/偏好层。
4. **全表多租户 SaaS 版**
   - 沿用既有 [ADR-0006](../adr/0006-single-tenant-first-with-multi-tenant-edition.md) 与 `.scratch/10-multi-tenant-saas-edition/spec.md` 规划，作为独立大版本系统性推进全库 **Tenant** 隔离与计费。
5. **确定性多步工作流编排（Workflow / DAG）**
   - 仅当 **Agent Skill** + 受限子智能体委派 + **Agent Automation** + BullMQ **Scheduled Job** 的组合无法满足高确定性长流程需求时，再评估引入代码优先（Code-first）的轻量状态机/工作流原语，避免演变为重型可视化低代码平台。
