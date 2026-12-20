# P1：多 Agent 管理、企业级知识库 RAG、模型高可用与站内评估闭环

Status: ready-for-agent
Related ADRs: ADR-0005, ADR-0008, ADR-0009, ADR-0010, ADR-0012, ADR-0020, ADR-0023, ADR-0024, ADR-0025, ADR-0026

> _与 ADR-0024（Standalone AI Agent Module, Console Architecture, and AI-Only Metering）及 ADR-0026 存在演进冲突，但值得重新讨论：ADR-0024 当时将运行时与 **Agent Skill** / **MCP Tool Source** 限定于单一内置 `copilot` 智能体，且将评估结果主要外送至 Phoenix。随着平台向开源生产级演进，解除单智能体硬编码、引入持久化知识库 RAG 落地已有 `rerank` 能力、增强多协议模型容灾并补齐站内质量评估闭环，是区分“演示型模板”与“可用企业平台”的关键跃升。_

## Problem Statement

即使完成了低门槛启动与基础交互优化，当前 **AI Agent** 模块在进入真实团队与生产环境时仍存在四处结构性能力缺口：

1. **单智能体硬编码无法支撑多角色业务场景**：整个系统只有一个写死在代码中的 `copilot`，无法由管理员针对不同部门或业务域（如运维巡检助手、制度问答助手、审批辅助助手）独立配置 System Prompt、专属 **Agent Skill**、受限 **MCP Tool Source**、专属知识库以及角色可见范围。
2. **缺乏企业知识库（RAG），已有 `rerank` 模型能力闲置**：当前对话仅能围绕单次上传的临时附件提问，无法对企业制度手册、FAQ、操作规范与历史文档建立持久化索引与跨会话语义检索；模型目录里已支持注册与调试 `rerank` 模型，却无任何业务链路消费。同时，**Agent Memory** 全量存于 Redis Hash 并在召回时全量拉取计算，随着数据增长存在持久化与检索性能瓶颈。
3. **模型运行时协议受限、无容灾且长对话易失忆**：运行时仅支持 OpenAI 兼容协议，导致直连 Anthropic（Messages 协议）或原生 Gemini 多模态模型无法进入生产场景；每个槽位仅绑定单一模型，上游限流（429）或超时即整轮失败；上下文窗口上限硬编码为固定小阈值，超限时直接丢弃早期消息而非摘要保留；**AI Metering** 仅统计 Token 数而不折算费用成本。
4. **评估与调试闭环高度依赖外部工具**：质量评分与用户反馈主要推送到外部 Phoenix，中小型开源部署若未搭建 Phoenix 则几乎看不到质量趋势；模型调试面板仅支持单轮非流式调用，无法评估首字延迟（TTFT）、多轮指令遵循或并排对比不同模型效果。

## Solution

将平台从“单一内置 Copilot”升级为生产可用的多 Agent 与知识库运行时平台：

1. **多 Agent 定义与编排管理**：新增数据库托管的 Agent 定义控制台，支持管理员按权限创建多个独立 Agent，分别配置系统提示词、默认与备选模型配置、绑定的 **Agent Skill** / **MCP Tool Source** / 知识库、角色/部门可见边界及受控子 Agent 委派策略；保留默认 `copilot` 作为系统内置或可维护入口。
2. **持久化企业知识库（Knowledge Base / RAG）**：基于 PostgreSQL `pgvector` 与 BullMQ 异步索引管线建设企业知识库模块，支持从受管 **File** 导入文档（PDF/Office/Markdown/纯文本）、可配置切片策略、向量化入库、混合检索（关键词全文 + 向量召回）并接入已注册的 `rerank` 模型做精排；全链路强制知识库级 RBAC 与 **Data Scope** 隔离，并在对话回答中返回可追溯的文档来源引用与片段定位。同步为 **Agent Memory** 提供向持久化向量存储迁移的平滑路径。
3. **模型运行时协议扩展、高可用路由、动态上下文压缩与成本核算**：
   - 在 `@tenson/agent` 运行时新增原生 Anthropic（Messages）与原生 Gemini 协议适配，解除既有场景对 `anthropic` 模型的限制；
   - 支持为场景或 Agent 配置有序的主备 **Model Assignment** 故障转移链（Fallback）与瞬断熔断；
   - 按模型实际上下文窗口元数据动态计算压缩阈值，并在溢出前执行 **LLM 摘要压缩（Summary Compaction）** 替代粗暴淘汰；
   - 为 **Agent Model** 增加可选输入/输出单价元数据，在 **AI Metering** 中扩展估算费用统计。
4. **站内评估/反馈质量看板与流式多轮调试 Playground**：将规则评估、LLM-as-a-Judge 评分与 **User** 反馈同步持久化到数据库，在站内提供质量概览看板、差评排查队列与离线评测集（Dataset）回归运行；升级模型调试面板为流式多轮 Playground，展示 TTFT / 吞吐速率并支持双模型并排 A/B 对比。

## User Stories

### 多 Agent 定义与管理

1. 作为拥有 Agent 管理 **Permission** 的管理员，我希望在后台查看所有已定义的 Agent（含内置 `copilot` 与自定义 Agent），查看其名称、标识、状态、绑定模型、关联知识库/工具数与可见范围，以便统一治理平台内的智能体资产。
2. 作为管理员，我希望创建和编辑自定义 Agent，配置其唯一 slug、显示名称、简介、System Prompt、默认对话 **Agent Model** 与推理强度、上下文策略、启停状态及允许使用的 **Role** 列表，以便在不发版的情况下上线面向不同业务线的专属助手。
3. 作为安全管理员，我希望管理员在为 Agent 绑定 **Agent Skill**、**MCP Tool Source** 或内置工具集时，严格校验不得越出其自身 **Authorization Snapshot**，且运行时依然取“Agent 允许集 ∩ 当前 **User** 权限集”的交集，以便自定义 Agent 永远不会成为提权通道。
4. 作为管理员，我希望为一个主 Agent 配置允许委派的子 Agent 列表及最大调用深度/次数上限，以便在可控边界内实现多专业角色协作。
5. 作为普通 **User**，我希望在 **Agent Workspace** 中仅看到我有权访问的已启用 Agent 列表，并可按需切换目标 Agent 发起新会话，且不同 Agent 的历史会话清晰归属与隔离，以便针对不同工作选用最合适的助手。
6. 作为管理员，我希望保护系统默认 `copilot` 不被误删除（但允许在受控范围内调整其附加指令、关联知识库与模型分配），以便全局右侧 Copilot 抽屉始终可用。

### 持久化企业知识库（Knowledge Base / RAG）

7. 作为拥有知识库管理 **Permission** 的管理员，我希望创建多个独立知识库（配置名称、描述、归属 **Department**、可见范围策略、绑定的 Embedding 模型、可选 Rerank 模型及默认切片参数），以便按业务域与保密级别组织企业文档。
8. 作为知识库维护者，我希望直接上传文档或从平台受管 **File**（**Standalone File**）批量导入 PDF、Office 文档、Markdown 与纯文本到知识库，并在后台异步查看每个文档的解析、切片与向量化进度及失败原因，以便不阻塞页面操作。
9. 作为知识库维护者，我希望预览单个文档的切片结果、手动触发单个文档重新索引或删除过期文档，并确保删除文档或知识库时同步清理所有关联向量分片且遵守受管 **File** 的引用计数生命周期，以便保持检索质量与存储整洁。
10. 作为知识库维护者，我希望在知识库管理页内直接执行“召回测试”（输入测试问题，查看混合检索初排分数、Rerank 精排分数及命中的原文片段），以便直观调优切片大小、Top-K 与相似度阈值。
11. 作为对话中的 **User**，当我向绑定了知识库的 Agent 提问时，我希望助手仅检索我当前 **Authorization Snapshot** 与 **Data Scope** 有权访问的知识库内容，并在回复中以结构化引用标注来源文档名、页码/章节与命中片段预览，以便核实结论真实性。
12. 作为安全管理员，当某个文档所属的 **Department** 或知识库权限策略发生变更、或该 **File** 被隔离/删除时，我希望后续检索立即生效拦截不再返回该文档片段，以便彻底杜绝 RAG 越权泄露。
13. 作为运维人员，当某个知识库切换了 Embedding 模型时，我希望系统明确标记需要重建索引并提供一键受控重建任务，而不是混用不同向量空间的索引导致检索失效。
14. 作为 **User**，我希望我的个人 **Agent Memory** 在持久化存储升级后依然保持原有每 **User** / **Session** / **API Key** 严格隔离与个人中心可查可删体验，且不再受 Redis 内存淘汰影响。

### 模型协议扩展、高可用路由、动态上下文与成本核算

15. 作为管理员，我希望能够将已注册的原生 Anthropic 模型与原生 Gemini 模型直接分配到 `chat`、`memory`、`evaluation` 或自定义 Agent 场景中，而不再被限制只能使用 OpenAI 兼容协议，以便充分利用各主流厂商的原生推理、缓存与多模态能力。
16. 作为管理员，我希望为每个语言模型槽位或自定义 Agent 配置有序的备选模型列表（Fallback Chain）及单次尝试超时策略，当主模型返回 429 限流、5xx 服务端故障或连接超时且尚未向客户端输出内容时自动平滑切换至备选模型，并在 **Agent Run** 中记录实际命中的模型与降级原因，以便提升生产稳定性。
17. 作为管理员，我希望为注册的 **Agent Model** 维护其上下文窗口上限及可选的每百万输入/输出 Token 单价，以便运行时自动按模型真实窗口控制压缩阈值，并在 **AI Metering** 中查看按 **Department** 汇总的估算费用趋势。
18. 作为进行超长多轮对话的 **User**，当对话接近模型上下文窗口上限时，我希望系统优先对较早的历史轮次生成结构化摘要（同时保留未完成的审批链路与近期原文），而非直接硬截断丢失早期关键约束，以便长会话保持连贯准确。

### 站内评估看板与流式多轮调试

19. 作为管理员或运营负责人，我希望无需部署外部 Phoenix 即可在站内查看 **Agent Run** 的质量评估看板，包括用户点赞/点踩采纳率、规则校验通过率、LLM-as-a-Judge 各项得分趋势及按 Agent/模型维度的对比，以便持续度量 AI 产出质量。
20. 作为管理员，我希望在站内筛选并查看带有差评或低分的评估记录（遵循 **Data Scope** 与隐私保护策略，对敏感字段保持脱敏），以便定位提示词、知识库或工具设计缺陷。
21. 作为管理员，我希望维护小型离线评测集（输入用例、预期规则或参考答案），并一键针对指定 Agent 或候选模型运行批量回归评测，对比不同版本得分变化，以便在切换模型或修改 System Prompt 前量化验证效果。
22. 作为管理员，我希望在模型调试面板中进行流式输出测试与多轮上下文对话调试，查看首字延迟（TTFT）、总耗时、估算吞吐（tokens/s）和 Token 消耗，并支持选择两个已注册模型对同一提示词进行并排 A/B 对比，以便科学选型模型。

## Implementation Decisions

### 1. 多 Agent 定义数据模型与运行时解耦

- **数据库 Schema**：
  - 新增 `agent_definitions` 表，包含 `id` / `slug`（唯一）、`name`、`description`、`systemPrompt`、`status`（`active` / `disabled`）、`isBuiltin`、`modelConfig`（可选覆盖默认 `chat` 模型、协议、推理强度及 Fallback 链）、`toolPolicy`（允许的内置工具清单与委派子 Agent 清单及深度/次数限额）、`allowedRoleIds`（或关联授权表）、`knowledgeBaseIds` 关联表、`createdBy` / `updatedAt` 等字段。
  - 放宽 `agent_skills` 与 `agent_mcp_servers` 中 `agentIds` 仅限 `["copilot"]` 的静态约束，使其可关联任意已注册的 `agent_definitions.slug`（或支持通配/显式多选）。
  - 保持 `agent_threads.agentId` 与现有路由 `/api/agents/{agentId}/*` 结构不变，将原先写死的 `z.literal("copilot")` 替换为动态查询已启用且对当前 **User** 授权可见的 Agent 定义。
- **权限与安全边界**：
  - 在 `agent` 权限模块下补充 `agent:definition:*` 细分 **Permission**（列表、创建、更新、删除）及对应审计动作，全部启用 `blockImpersonation: true`。
  - 管理员编辑 Agent 所绑定的工具、**Agent Skill**、**MCP Tool Source** 与知识库时，强制执行 `assertPermissionsWithinActorScope`；运行时二次按当前 **User** 的 **Authorization Snapshot** 取交集过滤。
  - 若配置了子 Agent 委派，子 Agent 运行必须继承当前 **User** 的 **Authorization Snapshot**、**Data Scope** 与 **AI Metering** 归属，并受最大嵌套深度与总调用次数限制防止循环委派。

### 2. 企业级知识库（Knowledge Base / RAG）与持久化向量记忆

- **存储与检索基础设施**：
  - 在 PostgreSQL 中启用 `pgvector` 扩展，新增知识库相关表：`agent_knowledge_bases`（归属 **Department**、可见性/角色权限、Embedding 模型绑定、可选 Rerank 模型绑定、切片配置、状态）、`agent_knowledge_documents`（关联受管 **File** ID、索引状态、切片数、错误信息、Embedding 空间指纹）与 `agent_knowledge_chunks`（分片序号、页码/位置元数据、原文内容、全文检索向量 `tsvector` 及向量列）。
  - 复用既有受管 **File** 安全管线（扫描通过后方可入库、**Attachment Reference** 引用绑定防止误删、原文件被隔离/删除时级联撤销检索可见性）。
  - 异步解析与切片向量化通过独立 BullMQ 队列在 Worker 进程执行，复用现有 PDF 文本抽取与 Office 文档解析能力，记录 **AI Metering**（Embedding 调用计入对应归属）并支持按文档重试与全库重建索引。
- **混合检索 + Rerank 重排与来源引用**：
  - 为绑定了知识库的 Agent 自动注入受控的只读知识库检索工具（遵循 **Data Scope** 与知识库权限过滤）。
  - 检索采用“全文 BM25/tsvector + 向量余弦相似度”两路召回经 RRF 融合；若知识库配置了启用的 `rerank` **Agent Model**，则通过既有受控网络传输与 SSRF 防护调用上游 Rerank 接口重排，Rerank 上游异常时可降级回退混合初排并记录告警。
  - 工具返回的结构化 `resultMetadata` 携带文档标识、名称、页码/段落与命中片段，前端以统一来源引用卡片展示，复用现有文档定位与预览交互。
- **Agent Memory 持久化演进**：
  - 新增持久化记忆存储适配（基于 PostgreSQL `pgvector`），保留既有 Redis 适配作为兼容回退或平滑双读迁移策略，保持 ADR-0023 定义的严格归属隔离与 Account Center 交互不变。

### 3. 多协议模型运行时、Fallback 容灾、动态上下文压缩与成本核算

- **原生协议适配器扩展**：
  - 在 `@tenson/agent` 服务端封装统一的多协议模型适配入口，除既有 OpenAI Responses 与 OpenAI Compatible 协议外，新增 Anthropic 原生 Messages 流式适配器与 Gemini 原生流式适配器（全部经由受控 SSRF 防护与凭证注入 `fetch` 传输）。
  - 更新 `agent_model_apis` 枚举与模型场景支持校验，使 `anthropic` 与原生 `gemini` 模型均可合法分配到语言模型槽位与自定义 Agent。
- **主备 Fallback 容灾**：
  - 扩展模型分配与 Agent 模型配置支持有序的 `fallbackModelIds` 列表。
  - 在首块内容尚未向客户端 SSE 写出前，若上游发生可重试故障（429、5xx、网络超时、连接中断），运行时自动按序切换下一个已启用的备选模型并记录故障转移事件到 `agent_runs.details`；一旦流式首字已下发，不再静默切换以免破坏半截输出语义。
- **动态上下文窗口与 LLM 摘要压缩**：
  - 为 `agent_models` 增加可选字段：`contextWindow`、`inputPricePerMillion`、`outputPricePerMillion`（预置目录提供合理默认值，允许管理员覆盖）。
  - 重构上下文压缩中间件：以当前选中模型的 `contextWindow`（扣除输出预留与附件预算）动态替代硬编码 `16_000` 阈值；当历史消息逼近阈值时，优先调用轻量摘要模型（或当前模型）对未固定（unpinned）的早期对话轮次生成滚动摘要并持久化为检查点，仅在摘要不可用或仍超限时回退至既有 `evictOldest` 兜底；继续严格保护活跃轮次与涉及写操作审批的完整工具调用对不被破坏。
- **费用成本核算**：
  - 在 **AI Metering** 用量记录与每日部门汇总中按当次模型单价快照记录估算费用（整数微美分/最小精度单位，避免浮点误差），在 `/agent/metering` 增加估算费用指标卡与趋势视图。

### 4. 站内评估看板、离线评测与流式多轮调试

- **站内评估与反馈持久化**：
  - 新增 `agent_evaluations`（记录 run/message 维度评分、类型 `feedback` / `rule` / `judge`、分值、标签、脱敏评语、评测模型与时间）与 `agent_eval_datasets` / `agent_eval_runs`（离线评测集与批量评测结果）表。
  - 既有评估 Worker 在保留可选 Phoenix 推送的同时，将评分结果双写落库；新增受 `agent:run:list`（及评测管理权限）与 **Data Scope** 保护的查询与统计接口，在 `/agent/runs` 或独立评估标签页提供质量概览、低分排查与回归评测界面。
- **流式多轮模型调试**：
  - 扩展模型调试 API 增加 SSE 流式调试端点（支持传入多轮 `messages` 数组、系统提示、采样参数与推理强度，并回传首字延迟 `ttftMs`、总耗时与 Token 用量），同时保留既有单轮探测接口兼容模型连通性测试。
  - 升级前端模型调试抽屉/页面，支持单模型多轮流式对话测试及双模型并排 A/B 对比视图。

## Testing Decisions

- **好测试的标准**：所有测试面向外部协议与业务不变量（HTTP/SSE 响应、数据库状态、权限与 **Data Scope** 隔离、降级容灾行为与界面呈现），不针对内部私有辅助函数堆砌脆弱单测。
- **后端主测试接缝（API + Worker 集成测试）**：
  - 复用 `createApiTestHarness` + 真实 PostgreSQL（含 `pgvector`）+ BullMQ Worker + 本地 HTTP 模拟上游服务端（模拟 OpenAI / Anthropic / Gemini 流式协议、Embedding、Rerank 与 429/5xx 故障注入），端到端验证：
    - 多 Agent 定义 CRUD、权限交集过滤、禁用 Agent 拦截、以及子 Agent 委派深度与次数上限；
    - 知识库创建、受管 **File** 导入→Worker 异步切片向量化→混合检索 + Rerank 精排→跨 **Department** / 无权限 **User** 隔离→文件删除/隔离后检索即时不可见；
    - 主模型首包前触发 429/5xx 自动切换至 Fallback 模型并写入 **Agent Run** 详情，以及首包后故障不静默拼接；
    - 评估结果与用户反馈落库聚合、离线评测集批量运行，以及流式多轮模型调试的 SSE 输出与 TTFT 统计。
- **协议与压缩单一传输接缝（`@tenson/agent`）**：
  - 仅在可注入的 `fetch` / 上游适配器传输边界测试原生 Anthropic/Gemini 流式分片解析、以及基于动态 `contextWindow` 触发 LLM 摘要压缩且保护审批调用对不被截断的行为。
- **前端测试接缝（Admin 组件测试）**：
  - 覆盖多 Agent 管理页、知识库管理与召回测试面板、流式多轮调试与 A/B 对比视图、以及站内评估看板的关键交互、权限显隐与错误态。
- **Prior Art**：参考仓库现有的 `agent.test.ts`、`agent-models.test.ts`、`agent-mcp.test.ts`、`agent-runs.test.ts`、`packages/agent/tests/compaction.test.ts`、`evaluators.test.ts` 与 Admin 对应控制台组件测试。

## Out of Scope

- 面向外部第三方系统的 OpenAI 兼容网关、嵌入式 Web Widget 与 IM 机器人通道（归入 P2 Spec）。
- 定时巡检/事件驱动的后台自主 Agent 与离线异步审批通知（归入 P2 Spec）。
- 隔离沙箱代码执行（Code Mode）、MCP `Resources`/`Prompts`/OAuth 2.1 以及自定义 Guardrails 规则引擎（归入 P2 Spec）。
- 可视化拖拽节点连线式 DAG 工作流编辑器（本阶段聚焦声明式多 Agent 定义与受控子 Agent 委派，避免过早引入重型画布维护负担）。
- 外部独立向量数据库（Milvus / Qdrant / Pinecone）插件化适配（本阶段以 PostgreSQL `pgvector` 为开箱零额外运维成本的默认标准）。

## Further Notes

- **领域词汇表待补齐**：本 Spec 引入了若干新领域概念（如 **Agent Definition**、**Knowledge Base**、**Knowledge Chunk**、**Evaluation Dataset**、**Model Fallback Chain**），在正式落地前建议通过 `/domain-modeling` 审视并补充至 `GLOSSARY.md` 与对应 ADR。
- **基础设施前提**：部署文档与本地开发 `docker-compose` 需将 PostgreSQL 镜像升级或切换为包含 `pgvector` 扩展的标准镜像，并在迁移脚本中做好扩展可用性检测。
- **阶段依赖**：依赖 P0 的最小化模型场景配置与会话级覆盖边界；同时为 P2 的“按指定 Agent 暴露对外网关/IM 渠道/定时自主执行”提供稳定的多 Agent 实体与知识库底座。
