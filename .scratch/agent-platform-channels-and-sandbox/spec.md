# P2：开放网关、外部渠道集成、自主后台 Agent 与安全护栏

Status: ready-for-agent
Related ADRs: ADR-0005, ADR-0008, ADR-0009, ADR-0010, ADR-0012, ADR-0020, ADR-0024, ADR-0025

> _范围收敛说明：原 P2 规划中的隔离代码沙箱（原 07）、MCP `Resources` / `Prompts` 与 Per-User OAuth 2.1（原 08）及 Skill/MCP 标准化导入导出（原 09）已整体迁移并整合至 `.scratch/agent-skill-and-mcp-redesign/`（Agent 工具箱规格与工单 `01`–`08`）；本规格聚焦开放网关、嵌入式 Widget、IM 渠道、自主后台 Agent、离线异步 HITL 审批与可配置安全护栏（工单 `01`–`06`）。_

## Problem Statement

完成 P0 与 P1 后，平台已拥有完善的后台多 Agent 与知识库能力，但作为一个希望被广泛集成到真实企业IT生态中的**开源 Agent 平台**，仍存在四类平台化短板：

1. **能力被锁死在后台 UI 内部，难以对外开放与多端触达**：外部业务系统或脚手架无法通过行业标准的 OpenAI SDK 调用平台内托管的 Agent（复用其知识库、**Agent Skill**、**MCP Tool Source**、权限与 **AI Metering**）；也缺少一行代码嵌入其他 Web 应用的对话 Widget，以及对接飞书、钉钉、企业微信、Slack、Telegram 等高频 IM 协作通道的能力。
2. **仅支持同步人机对话，缺乏后台自主执行与离线审批闭环**：Agent 只能被动等待 **User** 打开页面手动发消息触发，无法结合系统的 **Scheduled Job** 或领域事件进行每日审计巡检、异常告警归因与自动报表生成；当自主运行或长耗时对话触发敏感写操作 HITL 审批时，若审批人未守在对话页，审批就会静默卡死。
3. **代码执行沙箱长期空置，缺乏复杂数据分析与文件产出能力**：已预留的 `@tenson/agent/code-mode` 目前为空实现，面对表格深度清洗、统计计算、动态图表绘制或格式转换类任务，纯文本 LLM 往往出现幻觉或无法直接产出可下载工件。
4. **MCP 生态与企业合规护栏尚不完备**：当前 **MCP Tool Source** 仅支持 `Tools` 与静态加密请求头，无法消费 MCP `Resources` 与 `Prompts`，也不支持接入需要每用户 OAuth 2.1 授权的 SaaS MCP 服务；缺少标准化的 **Agent Skill** / MCP 配置导入导出以沉淀开源社区模板；缺少后台可配置的 Input/Output 安全护栏（Guardrails）以应对提示词注入与自定义敏感词合规要求。

## Solution

将平台从“后台应用内的 AI 模块”演进为“可对外服务、可多渠道触达、可自主运行、具备沙箱执行与合规护栏的开源企业级 Agent 平台”：

1. **开放网关与多渠道触达**：
   - 提供标准 OpenAI 兼容对外接口（支持流式与非流式），以平台既有 **API Key** 鉴权并完整继承对应 **User** / **Service Account** 的 **Authorization Snapshot**、**Data Scope**、**AI Metering** 与 **Audit Log**；
   - 提供可嵌入外部站点的轻量化 Web Widget 挂件（支持白名单 **Trusted Origin** 校验、外观主题与受限公开/令牌鉴权）；
   - 提供可插拔 IM 渠道适配器框架（首批覆盖飞书、钉钉、企业微信、Slack、Telegram Webhook），包含签名验签、用户身份映射、流式/分段更新回写与统一线程持久化。
2. **自主后台 Agent 与异步 HITL 审批**：
   - 打通 **Scheduled Job** 与领域事件触发器，允许配置按 Cron 周期或特定系统事件自动触发指定 Agent 执行任务，结果写入 **Agent Run** 与 **Job Log** 并支持通过 **Notice** / **Outbound Webhook** / IM 渠道投递摘要；
   - 建立异步 HITL 审批通知与回调机制：审批人离线时通过站内 **Notice**、邮件或 IM 互动卡片收到审批请求，并可在安全鉴权与幂等保护下远程批准、修改参数或拒绝，自动唤醒后续运行。
3. **隔离代码沙箱（Code Mode）**：
   - 落地 `@tenson/agent/code-mode`，通过统一的 `SandboxRunner` 边界对接隔离执行器（支持自托管隔离容器运行时或受控远端沙箱服务，强制 CPU/内存/磁盘/超时配额与默认断网策略），使授权 Agent 能安全执行代码分析上传数据，并将生成的图表/报告自动回传为平台受管 **File**（经由扫描与权限绑定）。
4. **MCP 协议完备化、生态导入导出与可配置 Guardrails**：
   - 扩展 **MCP Tool Source** 支持 `Resources` 只读挂载、`Prompts` 模板引用，以及每用户 OAuth 2.1 授权流（令牌按用户与连接加密存储、自动刷新与一键撤销）；
   - 支持 **Agent Skill**（标准 Markdown / `SKILL.md` Frontmatter 格式）与 **MCP Tool Source**（不含密钥的脱敏 JSON 清单）的导入导出，并内置社区常用模板导入向导；
   - 新增后台可配置的 Input/Output 安全护栏策略（Prompt Injection 检测规则、自定义敏感词/正则/PII 脱敏或阻断策略、按 Agent/角色绑定生效范围及拦截审计）。

## User Stories

### 开放网关、嵌入式 Widget 与 IM 渠道

1. 作为集成方开发者，我希望使用标准 OpenAI SDK 指向本平台的兼容端点，携带具有对话 **Permission** 的 **API Key** 并在 `model` 参数中指定平台托管的 Agent slug，即可获得与后台一致的流式/非流式响应、知识库检索与工具执行能力，以便零学习成本将平台 Agent 接入现有业务系统。
2. 作为安全管理员，我希望通过 OpenAI 兼容网关发起的每次请求都严格受限于该 **API Key** 的 **Permission** 子集、关联 **User** / **Service Account** 的 **Data Scope**、速率限制、**AI Metering** 配额与 **Audit Log**，且禁止触发需要交互式人工审批的写操作（或在明确配置下转为异步审批状态返回），以便开放 API 不会绕过治理体系。
3. 作为产品或运营人员，我希望在后台为指定 Agent 生成可嵌入第三方内部门户的 Web Widget 配置（设置允许嵌入的 **Trusted Origin** 白名单、主题样式、欢迎语与鉴权模式），并一键复制嵌入代码片段，以便快速在其他业务站点挂载客服或操作助手。
4. 作为管理员，我希望在后台配置和管理 IM 机器人渠道（飞书、钉钉、企业微信、Slack、Telegram），将加密存储的凭据/签名密钥绑定到指定 Agent，并配置 IM 外部身份到平台 **User** 的映射策略（复用既有外部身份绑定或显式绑定流程），以便员工在日常聊天工具中直接与授权 Agent 对话。
5. 作为安全工程师，我希望所有 IM 渠道入站 Webhook 强制验证平台签名与时间戳防重放，未绑定平台 **User** 或无权限的外部发送者直接被拒绝且不泄露任何内部信息，且所有出站消息发送遵循既有 SSRF 防护与加密凭据不回显原则。
6. 作为使用 IM 机器人的 **User**，我希望在群聊 `@机器人` 或私聊中提问时获得清晰的进度反馈与完整结果（含知识库引用摘要），且多轮上下文按 IM 会话维度自然延续并与后台我的会话隔离标识清晰可辨。

### 自主后台 Agent 与异步 HITL 审批

7. 作为运维或业务管理员，我希望在创建 **Scheduled Job** 时选择“执行 Agent 任务”处理器，绑定目标 Agent、执行提示词模板、执行身份（受限 **Service Account**）与结果投递目标（**Notice** / **Outbound Webhook** / IM 渠道），以便实现每日审计异常汇总、周报生成等无人值守巡检。
8. 作为管理员，我希望配置领域事件规则（如连续登录失败阈值、关键权限变更或导出任务失败）自动触发指定 Agent 进行只读归因分析并推送分析报告，同时内置冷却窗口与递归防环机制防止告警风暴，以便缩短故障排查响应时间。
9. 作为后台审批人，当某个自主任务或我已关闭页面的对话触发需要人工确认的高风险工具审批时，我希望通过站内 **Notice**、邮件或已绑定的 IM 互动审批卡片收到包含工具名、参数摘要与过期时间的审批通知，以便及时响应而无需一直停留在对话页。
10. 作为审批人，我希望在站内待办审批列表或已验签的 IM 回调中点击批准/拒绝（或跳转站内修改参数后批准），系统以与同步中断相同的幂等键与权限校验安全恢复被挂起的 **Agent Run**，并在超期未处理时自动取消中断且记录审计。

### 隔离代码沙箱（Code Mode）

11. 作为拥有数据分析需求与对应沙箱 **Permission** 的 **User**，当我向支持代码模式的 Agent 上传 CSV/Excel 或要求进行复杂统计与图表绘制时，我希望助手能在隔离沙箱中运行脚本完成计算，并将生成的图表图片或处理后的文件直接呈现在对话中供预览和下载，以便获得精确可复现的分析结果。
12. 作为安全管理员，我希望代码沙箱执行受到严格的资源与安全硬约束：仅允许显式授权的 Agent 与 **User** 启用、强制 CPU/内存/执行时长/输出体积上限、默认禁止访问宿主机文件系统与任何内网地址（SSRF 隔离）、单次执行后彻底销毁临时沙箱状态，以便杜绝代码执行带来的逃逸或横向渗透风险。
13. 作为管理员，我希望在后台配置沙箱运行模式（关闭 / 受控容器运行时 / 远端托管沙箱连接）并测试沙箱连通性，当沙箱不可用或被关闭时，相关代码执行工具自动隐藏且不影响其他对话功能。
14. 作为安全审计员，我希望沙箱产出的任何文件在返回给 **User** 之前都必须进入平台受管 **File** 管线（记录大小/类型白名单校验、安全扫描与会话归属绑定），并在 **Agent Run** 详情中可追溯每次沙箱执行的耗时、退出状态与资源用量（不含敏感密钥）。

### MCP 协议完备化、生态导入导出与可配置安全护栏

15. 作为管理员，我希望 **MCP Tool Source** 除 `Tools` 外还支持发现与按白名单启用远端 MCP 服务暴露的 `Resources`（只读数据资源）与 `Prompts`（结构化提示模板），以便更完整地对接生态内标准 MCP 服务器。
16. 作为需要对接第三方 SaaS（如代码托管、工单或文档平台）的管理员与 **User**，我希望 **MCP Tool Source** 支持 OAuth 2.1 授权模式：管理员配置客户端信息与受控回调地址后，每个 **User** 可在个人设置或首次调用前完成个人 OAuth 授权、查看授权状态并随时撤销，服务端按用户隔离加密存储与自动刷新令牌，以便以最小个人权限安全调用外部 SaaS 工具。
17. 作为开源项目管理员，我希望一键将平台内的 **Agent Skill** 导出为标准 Markdown（含 Frontmatter 元数据）文件包，也能从本地导入外部开源 `SKILL.md` 文件（导入时默认设为 `disabled` 并强制要求管理员显式复核所需 **Permission**），以便快速复用社区沉淀的技能资产。
18. 作为管理员，我希望导出脱敏的 **MCP Tool Source** 配置清单（自动剔除所有加密凭据）或从预设模板/JSON 导入新源（导入后默认禁用并要求先测试发现工具再启用），以便在多环境间安全迁移配置。
19. 作为合规管理员，我希望在后台配置可启停的输入/输出安全护栏策略（包括 Prompt Injection 检测规则、自定义敏感词库、正则 PII 脱敏或直接阻断策略、以及绑定的目标 Agent 范围），并在触发拦截或脱敏时写入合规 **Audit Log** 与评估记录，以便满足不同行业的内容安全与合规要求。

## Implementation Decisions

### 1. OpenAI 兼容网关、嵌入式 Widget 与 IM 渠道适配

- **OpenAI 兼容网关**：
  - 新增独立兼容路由组（如 `/api/v1/chat/completions` 与 `/api/v1/responses`），复用现有 Bearer **API Key** 鉴权、限流与 `Authorization Snapshot` 解析。
  - 将请求中的 `model` 映射为目标 Agent slug（支持带可选后缀或默认 `copilot`），复用统一 `@tenson/agent` 运行时执行知识库检索、工具调用、安全护栏与 **AI Metering**，并将内部流式分片协议无损转换为标准 OpenAI SSE / JSON 响应格式（包括 `usage` 与错误码规范）。
  - 对于在非交互式兼容接口中触发的需审批写工具，默认拒绝执行并返回明确拒绝理由（或仅在显式配置支持异步审批模式时挂起返回待审批标识）。
- **嵌入式 Web Widget**：
  - 新增 `agent_widgets` 配置表（绑定目标 Agent、允许嵌入的 **Trusted Origin** 列表、外观/文案配置、鉴权模式：既有会话 Cookie 或受控短生命周期签发令牌、启停状态与独立限流）。
  - 提供独立轻量构建产物与受控 CORS / `frame-ancestors` 安全响应头，严格限制只能被白名单 **Trusted Origin** 加载，绝不向匿名外部源暴露内部管理 API。
- **可插拔 IM 渠道层**：
  - 新增 `agent_channels` 配置表（渠道类型 `feishu` / `dingtalk` / `wecom` / `slack` / `telegram`、绑定 Agent、加密凭据与验签密钥、身份绑定策略、启停状态）与会话映射表（外部会话键 → `agent_threads.id`）。
  - 抽象统一 `ChannelAdapter` 契约负责入站验签/解析、出站发送/卡片更新与审批回调验签；所有入站消息验签通过后进入异步 BullMQ 队列执行 Agent，避免阻塞 IM 平台极短的 Webhook 超时窗口；所有出站请求经过统一 SSRF 防护。

### 2. 自主后台 Agent 与异步 HITL 审批

- **定时与事件触发集成**：
  - 在现有 **Scheduled Job** 处理器注册表中新增 Agent 执行处理器，强制绑定明确的受限 **Service Account** 身份（绝不使用隐式 **Super Admin** 权限运行无人值守任务），执行结果同时写入 **Agent Run** 与 **Job Log**。
  - 新增受控的事件触发规则表 `agent_triggers`，订阅选定内部领域事件，强制配置冷却期（cooldown）、每小时最大触发次数配额及防自触发标记（Agent 自身产生的事件不再递归触发触发器）。
- **异步 HITL 审批闭环**：
  - 扩展 `agent_interrupts` 增加过期时间（`expiresAt`）、通知渠道投递状态与回调令牌校验元数据；新增待审批任务收件箱接口与站内 UI 入口（受 **Permission** 与审批人归属过滤）。
  - 当中断进入 `pending` 且发起方离线（或属于异步自主运行）时，触发异步通知任务投递至站内 **Notice** / 邮件 / IM 审批卡片；审批人在站内或经签名校验的 IM 回调中完成决策后，通过既有幂等恢复机制入队恢复执行 `agent_runs`，超时未决的中断由周期性清理任务自动标记 `cancelled`。

### 3. 隔离代码沙箱（`@tenson/agent/code-mode`）

- **单一 `SandboxRunner` 执行契约**：
  - 在 `@tenson/agent/code-mode` 中定义极简高层 `SandboxRunner` 接口（输入：语言、脚本、只读输入文件映射、CPU/内存/超时配额；输出：截断后的 stdout/stderr、退出码、产出文件列表与资源指标）。
  - 提供至少两种可配置后端实现：受控远端沙箱 API 适配器（遵循 SSRF 与加密密钥治理）以及面向自托管部署的隔离容器/微虚机沙箱网关适配器；严禁在 API/Worker 宿主机进程内直接 `eval` 或 `child_process` 执行用户/模型生成代码。
- **权限、文件闭环与审计**：
  - 新增独立沙箱执行 **Permission**（如 `agent:code:execute`）及 Agent 级开关，双重授权方可在运行时注入代码执行工具。
  - 输入文件仅从当前 **User** 有权访问的会话附件中只读挂载；沙箱产出的文件经类型/体积白名单校验后写入平台受管 **File** 存储并进入既有扫描与会话引用绑定管线，再以结构化下载/预览卡片呈现。

### 4. MCP 协议完备化、导入导出与可配置 Guardrails

- **MCP `Resources`、`Prompts` 与 OAuth 2.1**：
  - 扩展 `agent_mcp_servers` 支持 `authMode`（`none` / `static_headers` / `oauth2`）、加密存储的 OAuth 客户端配置、`resourcePolicy` 与 `promptPolicy` 白名单；新增 `agent_mcp_user_tokens` 表按 `userId + serverId` 绑定记录级 AAD 加密存储个人 OAuth 访问/刷新令牌。
  - 扩展测试发现接口一并返回远端 `tools`、`resources` 与 `prompts`；运行时将已批准的 `resources` 暴露为受控只读读取能力，将 `prompts` 接入前端 `/` 快捷菜单与服务端模板解析。
- **生态导入导出**：
  - 为 **Agent Skill** 新增标准 Markdown（YAML Frontmatter + 正文）导入/导出接口与批量预览校验；为 **MCP Tool Source** 新增脱敏 JSON 清单导入/导出接口；所有导入条目强制初始 `status: "disabled"`、执行权限范围校验并记录 **Audit Log**。
- **可配置安全护栏（Guardrails）**：
  - 新增 `agent_guardrails` 规则表（规则类型：输入检测/输出检测、匹配模式：敏感词/正则/内置 Prompt Injection 启发式或分类器检测、动作：`block` / `redact` / `warn`、作用范围：全局或指定 Agent、优先级与启停状态）。
  - 在 `@tenson/agent` 运行时入口（用户消息进入模型前）与流式/最终输出边界接入统一 Guardrail 中间件，阻断或脱敏事件同步记录到 **Audit Log** 与评估数据表，并针对所有渠道（后台对话、OpenAI 网关、Widget、IM、自主任务）一致生效。

## Testing Decisions

- **好测试的标准**：所有测试面向外部协议契约、安全红线与端到端行为（鉴权/签名校验、权限与 **Data Scope** 隔离、沙箱配额与文件回流、异步恢复幂等性、护栏拦截），不耦合渠道 SDK 内部封装或护栏实现细节。
- **后端主测试接缝（API + Worker 集成测试）**：
  - 复用 `createApiTestHarness` + BullMQ Worker + 本地模拟外部端点，端到端验证：
    - OpenAI 兼容网关通过 **API Key** 完成流式与非流式调用、权限越界拒绝、计量扣减与 HITL 写工具安全拦截；
    - Widget **Trusted Origin** 白名单放行/拒绝与令牌有效期校验；
    - IM Webhook 验签成功/失败与重放拒绝、未绑定身份拒绝、异步回复回写与 IM 审批卡片回调恢复挂起的 **Agent Run**；
    - **Scheduled Job** 与领域事件触发自主 Agent 执行（校验冷却期与防递归环）、离线审批通知发出及超时自动取消；
    - MCP `Resources` / `Prompts` 发现与白名单执行、Per-User OAuth 2.1 令牌隔离与撤销、Skill/MCP 导入默认禁用且剔除密钥导出；
    - Guardrails 规则在输入阻断、输出脱敏与审计记录上跨所有入口一致生效。
- **沙箱单一接缝（`SandboxRunner`）**：
  - 常规 API 集成测试注入受控 Fake `SandboxRunner`，端到端验证双重权限门禁、超时/输出超限处理、产物进入受管 **File** 管线与审计记录；另保留独立可选契约测试套验证真实隔离沙箱适配器的断网与资源限制能力。
- **前端测试接缝（Admin & Widget 测试）**：
  - 覆盖渠道管理、Widget 配置、异步待审批列表、Skill/MCP 导入导出向导、安全护栏配置页以及 Widget 独立挂载容器的基础交互与权限显隐。
- **Prior Art**：参考仓库现有的 `agent.test.ts`、`agent-mcp.test.ts`、Webhook 签名与 SSRF 集成测试（`webhooks.test.ts`）、定时任务集成测试（`jobs`）及受管文件上传/扫描测试。

## Out of Scope

- 为单个 IM 平台开发重型原生客户端插件或音视频通话接入（仅覆盖标准 Webhook 文本/卡片/附件交互）。
- 在宿主机进程内直接运行不受隔离的 Python/Node 脚本或重新开放 `stdio` 本地 MCP 传输。
- 多租户商业计费账单、在线支付与外部客户自助注册门户（归属 SaaS 商业化体系，超出本开源 Agent 平台范围）。
- 全量视觉 GUI 自动化（Computer Use / 浏览器操控型 Agent）。

## Further Notes

- **领域词汇表待补齐**：本 Spec 引入的新概念（如 **Agent Channel**、**Agent Widget**、**Agent Trigger**、**Code Sandbox**、**Agent Guardrail**）在落地前建议通过 `/domain-modeling` 审视并补充至 `GLOSSARY.md` 与对应 ADR。
- **阶段依赖**：强依赖 P1 的多 Agent 定义与持久化评估存储（OpenAI 网关、Widget、IM 渠道、定时/事件触发均需绑定具体 Agent 定义，护栏事件需汇入统一评估与审计体系）。
- **开源采用文档**：本阶段完成后建议同步补齐“外部 OpenAI SDK 接入指南”、“IM 机器人配置示例”、“安全部署隔离代码沙箱指南”与“开源 Skill/MCP 模板导入指南”，最大化社区采用率。
