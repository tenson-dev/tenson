# P2：定时自主 Agent、站内异步审批闭环与自托管容器沙箱网关

Status: ready-for-agent
Related ADRs: ADR-0005, ADR-0008, ADR-0009, ADR-0010, ADR-0012, ADR-0020, ADR-0024, ADR-0025

> _范围收敛说明：原 P2 规划中面向工具箱的隔离沙箱契约、MCP `Resources`/`Prompts`/OAuth 2.1 及 Skill/MCP 导入导出已在 `.scratch/agent-skill-and-mcp-redesign/` 完整交付；原 P2 中面向外部 SaaS 化的 Guardrails、OpenAI 兼容网关、嵌入式 Web Widget、五平台 IM 渠道与领域事件触发器经评估对企业内部后台 ROI 过低且维护债过重，已正式裁剪。本规格聚焦三项高实用价值能力：定时自主 Agent 任务、站内异步 HITL 审批收件箱与本地可一键启动的自托管容器沙箱网关（工单 `01`–`03`）。_

## Problem Statement

完成 P0、P1 与 Agent 工具箱升级后，平台已具备完整的多 **Agent Definition**、知识库、**Agent Skill** 包目录、**MCP Tool Source**（含 OAuth 2.1）与隔离沙箱契约，但在日常企业后台落地中仍存在三类真实断点：

1. **Agent 仍停留在“人来问才动”的同步对话模式**：管理员已经拥有完善的 **Scheduled Job**、**Service Account**、站内 **Notice**、邮件与 **Outbound Webhook** 体系，却无法直接调度一个受限 Agent 按 Cron 定时执行审计异常汇总、周报统计或巡检分析并投递结果。
2. **高风险写操作 HITL 审批强依赖发起人停留在聊天页面**：当定时自主任务或长耗时对话触发需要人工确认的写操作中断时，若审批人不在对话页，审批就会静默挂起且没有集中待办入口、离线通知或超时自动取消机制。
3. **沙箱执行协议已完备，但缺少开箱即用的自托管容器网关**：`@tenson/agent/code-mode` 与 `/agent/settings` 的 `container_gateway` 适配器已经就绪，但仓库尚未附带可随 `docker compose` 一键启动的轻量隔离容器网关，导致本地与私有化部署无法零第三方依赖地直接运行 Python / JavaScript 代码与脚本型 **Agent Skill**。

## Solution

以最小复杂度复用既有企业后台底座（**Scheduled Job**、**Service Account**、**Notice**、**Outbound Webhook**、邮件、**Agent Run**、**Audit Log** 与 Docker Compose），补齐三块高价值闭环：

1. **Scheduled Job 自主后台 Agent 任务**：
   - 在现有 **Scheduled Job** 处理器注册表中新增 Agent 执行处理器，强制绑定明确的受限 **Service Account** 身份（严禁以隐式 **Super Admin** 运行）与目标已启用 **Agent Definition**；
   - 执行复用统一 `@tenson/agent` 运行时（遵循该 **Service Account** 的 **Authorization Snapshot**、**Data Scope**、**AI Metering** 与工具白名单），同步写入 **Agent Run** 与 **Job Log**，并将摘要投递至站内 **Notice**、**Outbound Webhook** 或邮件。
2. **站内异步 HITL 审批收件箱、离线通知与超时取消**：
   - 扩展 `agent_interrupts` 增加 `expiresAt`（过期时间）与通知派发状态；当写操作中断挂起且源自自主任务或发起方离线时，通过异步队列向目标审批人发送站内 **Notice**（及可选邮件）提醒；
   - 新增受 **Permission** 与归属范围约束的“待审批收件箱”接口与 Admin 页面入口，支持查看工具名、参数差异与剩余有效期，按既有幂等键批准、编辑参数后批准或拒绝，并在异步队列中恢复挂起的 **Agent Run**；周期任务自动取消超期未决中断并记入 **Audit Log**。
3. **自托管轻量容器沙箱网关（`sandbox-gateway`）**：
   - 提供独立部署的轻量 HTTP 容器沙箱网关服务（独立 `Dockerfile` 与 `docker-compose.yml` 的 `profiles: [sandbox]` 可选服务，绝不与 API/Worker 共享进程或将 `docker.sock` 暴露给 API）；
   - 严格实现 `@tenson/agent/code-mode` 的 `/probe` 与 `/run` 协议（Bearer 令牌鉴权、Python / JavaScript 运行时、`--network=none` 断网、只读挂载输入文件与技能包、CPU/内存/磁盘/超时/输出字节硬上限、非 root 执行、单次执行后彻底销毁容器），支持在后台 `/agent/settings` 选择“容器网关”一键测通并真正运行数据分析与脚本型 **Agent Skill**。

## User Stories

1. 作为运维或业务管理员，我希望在创建 **Scheduled Job** 时直接选择“执行 Agent 任务”处理器，配置目标 **Agent Definition**、提示词模板、受限 **Service Account** 身份以及结果投递目标（站内 **Notice** / **Outbound Webhook** / 邮件），以便实现每日审计巡检、异常汇总与周期报表自动生成。
2. 作为安全管理员，我希望定时自主 Agent 严格受限于所绑定 **Service Account** 的 **Permission**、**Data Scope** 与 **AI Metering** 配额，每次执行都在 **Agent Run** 与 **Job Log** 中可双向追溯且绝不隐式提权。
3. 作为后台审批人，当定时自主任务或我已离开对话页的会话触发高风险写操作审批时，我希望收到站内 **Notice**（及可选邮件）通知，并在统一的“待审批收件箱”中查看参数、批准/修改参数或拒绝，系统安全异步恢复挂起的 **Agent Run**；若超过有效期则自动取消并留痕。
4. 作为自托管部署者或本地开发者，我希望通过 `docker compose --profile sandbox up -d` 一键拉起轻量隔离容器沙箱网关，在 `/agent/settings` 填入网关地址与令牌并通过连通性测试，无需购买第三方云沙箱即可真实运行 Python / JavaScript 代码分析与带 `scripts/` 的 **Agent Skill**。

## Implementation Decisions

1. **Scheduled Job 自主 Agent**：
   - 复用 `apps/api/src/modules/jobs/registry.ts` 注册 `agent.run`（或语义化处理器键）任务处理器，配置保存在任务 `payload` 中并由严格 Zod Schema（带 `validationMessage`）校验；
   - 创建/编辑引用该处理器的任务时，校验操作者具备操作目标 **Agent Definition** 与所选 **Service Account** 权限范围的治理权（禁止 **Impersonation**、禁止借低权角色绑定高权 **Service Account**）；
   - 执行结果摘要按配置投递至既有 **Notice**、**Outbound Webhook**（复用既有事件派发与 SSRF 治理）或邮件，投递失败独立记录告警而不掩盖原 **Agent Run** 状态。
2. **站内异步 HITL 审批闭环**：
   - 扩展 `agent_interrupts`（`expiresAt`、`notifiedAt`）与既有幂等恢复服务，完全不依赖外部 IM 平台；
   - 异步恢复通过 BullMQ Worker 执行，强制复核审批人实时 **Authorization Snapshot**、拒绝 **Impersonation**、校验 `pending` 状态与未过期；
   - 新增周期性超时清理任务，将过期未决中断置为 `cancelled`、结束挂起运行并写入合规 **Audit Log**；
   - Admin 在 `/agent/runs` 增加“待审批”视图（或独立收件箱页签），与运行详情保持单源无冗余信息。
3. **自托管容器沙箱网关**：
   - 网关作为独立隔离进程/容器部署（如 `services/sandbox-gateway/`），不进入 `apps/api` 或 `apps/worker` 依赖图，确保既有 `tests/architecture/code-sandbox.test.ts` 宿主机零执行红线继续成立；
   - 网关每次 `/run` 使用临时只读工作目录 + 独立输出目录拉起硬化临时容器（`--network=none`、`--read-only`、`--cap-drop=ALL`、`--security-opt=no-new-privileges`、非 root UID、`--cpus`、`--memory`、`--pids-limit`、超时强杀与容器自动清理），并可选配置 `SANDBOX_CONTAINER_RUNTIME=runsc`（gVisor）进一步加强内核隔离。

## Testing Decisions

- **后端集成测试（`createApiTestHarness` + BullMQ Worker）**：
  - 验证定时 Agent 任务以受限 **Service Account** 执行、**Data Scope** 与 **AI Metering** 生效、**Job Log** 与 **Agent Run** 关联以及 **Notice** / **Outbound Webhook** 投递；
  - 验证离线 HITL 通知派发、待审批收件箱查询与越权拦截、批准/编辑参数/拒绝的幂等异步恢复、**Impersonation** 拦截以及超时自动取消与审计记录。
- **沙箱网关契约测试**：
  - 单元测试覆盖令牌鉴权、路径穿越拒绝、输出截断与限流；
  - 可选 Docker 契约测试（基于真实本地容器镜像）验证 Python / JavaScript 执行、只读输入与技能包挂载、产物文件返回、默认断网阻断与超时强杀。
- **Admin 组件测试**：
  - 覆盖定时任务表单的 Agent 处理器配置、待审批收件箱筛选与决策交互、以及三语词条与无障碍约束。

## Out of Scope

- 可配置 Input/Output Guardrails 规则引擎、OpenAI 兼容对外网关、嵌入式 Web Widget、多平台 IM 机器人渠道及领域事件触发器（均已评估裁剪，避免不必要的维护复杂度）。
- 有状态持久桌面/交互式终端容器（坚持无状态单次隔离执行与受管 **File** 回流模型）。
- 在 `apps/api` 或 `apps/worker` 宿主机进程内直接执行代码或挂载 `docker.sock`。

## Further Notes

- 建议在推进本阶段或发布前，顺手通过 `/domain-modeling` 更新 `GLOSSARY.md` 中 **Agent Skill** 与 **Code Sandbox** 的最新定义。
