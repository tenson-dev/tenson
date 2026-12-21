# Agent Automations V2（个人自动化、分级授权、对话创建与通知闭环）

## Overview

在已完成个人自动化基础模块（`0069` / `0070`）之上，全面吸收 WeKnora 的成熟产品与交互设计，打造完整、克制、AI-First 的个人自动化与站内通知体验：

1. **权限分级（`accessLevel`）+ 常驻工具授权（Grants）**：
   - 保留本人严格私有隔离（`userId = actor.userId`）、本人实时 **Authorization Snapshot** 与 **Data Scope** 约束、以及 **Impersonation** 拦截；
   - 不再一刀切禁止写操作，支持三档 `accessLevel`：`read_only`（仅只读）、`confirm`（写前确认，默认）、`auto_write`（允许自动写入，不含破坏性操作），并支持单条自动化的常驻工具授权白名单（`agent_automation_grants`）与候选一键授权/随时撤销；
   - 严禁自动化在后台调用创建/修改/删除自动化的工具（防递归套娃死循环）。
2. **触发与自保护增强**：
   - 触发器支持周期 `cron`（含每周多选星期）与一次性定时 `once`（执行后自动结束）；
   - 指令支持纯文本变量替换（`{{now}}`、`{{last_run_at}}`、`{{last_success_at}}`、`{{automation_name}}`）；
   - 支持 `carryLastResult`（每次新会话可选携带上一次成功简报作为只读背景，避免无限长会话烧 Token）；
   - 支持自动化会话隔离（`agent_threads.runtimeMode = "automation"`，不污染主聊天列表，点简报/通知仍可直达打开）；
   - 连续失败达到阈值（5 次）或权限/智能体失效时自动暂停并记录 `pausedReason`，发站内通知告知本人。
3. **AI-First 对话创建 + `/schedule` 斜杠技能**：
   - 新增内置 `/schedule` 技能（`packages/agent/skills/schedule/SKILL.md`）与 3 个内置工具（`listMyAutomations`、`createMyAutomation`、`updateMyAutomationStatus`），接入 `copilot` 默认工具集；
   - 点击「新建自动化」优先弹出轻巧的一句话 AI 创建引导弹窗，输入自然语言后自动携带浏览器时区打开全局右侧 Copilot 抽屉完成对话创建，同时提供「手动配置」直达分 Tab 编辑器。
4. **卡片网格 + 详情抽屉 + 左侧分 Tab 编辑器 + 双轨通知铃铛**：
   - `/agent/automations` 改用响应式多列卡片网格（末尾附虚线「+ 新建」卡与个人灵感快捷芯片），告别空洞主从分栏；
   - 点击卡片打开右侧详情抽屉，展示「常驻授权」弹层与**按日期分组的简报时间线**（整块摘要可点击直达会话）；
   - 手动编辑器采用**左侧 3 Tab 设置式弹窗**（基本信息 / 触发计划 / 执行与通知），底部固定栏左侧实时展示「下次运行时间」，彻底告别超长滚动表单；
   - 升级右上角 `HeaderNoticeBell` 为双轨结构：上方实时「待处理」（当前用户未过期/未处理的 HITL 审批，处理即消失）+ 下方「历史通知」（自动化失败/暂停/待审批必通知，成功通知按开关决定，点击通知直达 `/agent/automations?automationId=...&runId=...` 并高亮对应记录）。

## Implementation Decisions

### 1. 数据库 Schema 与增量迁移（`packages/db`）

> **重要**：`0069_agent-automations.sql` 与 `0070_private-agent-automations.sql` 已应用于本地库，**绝对禁止修改或删除 `0069`/`0070` 及对应快照**；必须通过 `drizzle-kit generate` 生成新的增量迁移 `0071_*.sql`。

- 扩展 `agent_automations` 表（`packages/db/src/schema/agent.ts`）：
  - `triggerType`: `text("trigger_type", { enum: ["cron", "once"] }).notNull().default("cron")`
  - `runAt`: `timestamp("run_at", { withTimezone: true })`（`once` 模式必填，校验 `trigger_type = 'once' => run_at IS NOT NULL`）
  - `cronExpression`: 允许 `once` 模式下为空字符串或沿用非空约束（建议 `once` 时存 `""` 并由 schema 校验 `cron` 必为合法 Cron、`once` 必为有效 `runAt`）
  - `accessLevel`: `text("access_level", { enum: ["read_only", "confirm", "auto_write"] }).notNull().default("confirm")`
  - `carryLastResult`: `boolean("carry_last_result").notNull().default(false)`
  - `approvalTimeoutMinutes`: `integer("approval_timeout_minutes").notNull().default(1440)`（CHECK `BETWEEN 1 AND 10080`）
  - `consecutiveFailures`: `integer("consecutive_failures").notNull().default(0)`
  - `pausedReason`: `text("paused_reason")`
- 新增 `agent_automation_grants` 表：
  - `id`: `bigserial("id", { mode: "number" }).primaryKey()`
  - `automationId`: `bigint("automation_id", { mode: "number" }).notNull().references(() => agentAutomations.id, { onDelete: "cascade" })`
  - `userId`: `text("user_id").notNull().references(() => sysUsers.id, { onDelete: "cascade" })`
  - `toolName`: `text("tool_name").notNull()`
  - `riskLevel`: `text("risk_level", { enum: ["write", "destructive"] }).notNull().default("write")`
  - `createdAt`: `timestamp("created_at", { withTimezone: true }).notNull().defaultNow()`
  - 唯一约束 `unique("agent_automation_grants_auto_tool_unique").on(t.automationId, t.toolName)`，索引 `(userId, automationId)`。
- 站内通知直达链接支持（`sys_notices` 或 `notice.content` 轻量元数据）：
  - 若需要支持通知点击跳转 `/agent/automations?automationId=...&runId=...`，可在 `sys_notices` 增加可选 `actionUrl: text("action_url")`（严格校验仅允许站内以 `/` 开头的相对安全路径，防开放重定向），并在 `/api/notices/inbox` 响应中透出 `actionUrl`，改动最小且完全类型安全。

### 2. 后端权限分级、Grants、HITL 恢复、Once 调度与会话隔离（`apps/api`）

- **工具过滤与自动放行规则（`chat.ts` & `packages/agent`）**：
  - 将 `readOnly?: boolean` 升级为 `automationPolicy?: { accessLevel: "read_only" | "confirm" | "auto_write"; grantedTools?: readonly string[]; approvalTimeoutMinutes?: number }`；
  - 自动化后台运行**始终禁止**以下工具：客户端无 `execute` 工具、交互式 `forms`、`exportBannedUsers`、以及自动化自管理写工具（`createMyAutomation`、`updateMyAutomationStatus`）防递归；
  - `read_only`：仅允许 `riskLevel === "read"` 工具，`onApproval = undefined`；
  - `confirm`：允许本人有权调用的 `read` + `write` + `destructive` 工具；对于在 `grantedTools` 白名单内的工具，放行执行（无需挂起审批）；未授权的写/破坏性工具走 HITL 审批挂起（`expiresAt = now + approvalTimeoutMinutes`），并通过 `approvals.notify` 提醒本人；
  - `auto_write`：允许本人有权调用的 `read` + `write` 工具自动放行；`destructive` 工具仍需审批或在 `grantedTools` 中显式授权；
  - 无论何种级别，每次工具执行均实时校验本人 `Authorization Snapshot` 与 `Data Scope`，权限被回收立即拒绝。
- **HITL 恢复闭环（`approvals/worker.ts` & `approvals/service.ts`）**：
  - 放开 `row.automationId !== null` 的审批恢复！
  - 仅允许该自动化本人（`automation.userId === approver.userId`，且非 Impersonation）审批自己的自动化中断；
  - 恢复执行时加载对应自动化的最新 `automationPolicy` 与本人实时快照，在 `result.status === "completed"` 后调用 `completeAutomation` 落盘摘要、清零 `consecutiveFailures` 并按配置投递通知；若再次挂起则保持 `interrupted`；
  - 个人自动化待审批查询：新增或扩展 `GET /api/agent/approvals/pending-mine`（或支持 `GET /api/notices/inbox` / `GET /api/agent/automations/pending-approvals`），严格实时查询当前用户本人名下 `status = 'pending'` 且未过期的审批项，供右上角铃铛「待处理」实时展示（不写入历史通知表，处理后立刻消失）。
- **一次性定时（`once`）与模板变量、携带上次结果、自动暂停**：
  - `queue.ts` 对 `triggerType === "once"` 使用 BullMQ 延迟任务（`delay = Math.max(0, runAt - now)`，固定 jobId 防重复）；执行一次后自动标记 `status = "paused"`（已结束），支持 `nextRunAt` 对未到期的 `once` 返回 `runAt`、到期执行后返回 `null`；
  - `execution.ts` 在运行前展开变量 `{{now}}`、`{{last_run_at}}`、`{{last_success_at}}`、`{{automation_name}}`；若 `carryLastResult === true` 且存在上次成功摘要，将其作为不可信只读背景段（截断至 4000 字符）附加到上下文；
  - 执行失败时递增 `consecutiveFailures`，当达到 5 次或因权限/用户/智能体不可用失败时，自动将 `status` 置为 `"paused"`、写入 `pausedReason`，并发送一条站内通知给本人（带 `actionUrl: /agent/automations?automationId={id}`）；执行失败时默认发送失败站内通知给本人；手动重新启用或更新配置时清零 `consecutiveFailures` 与 `pausedReason`。
- **会话隔离（`runtimeMode = "automation"`）**：
  - 自动化后台运行新建的 `agent_threads` 写入 `runtimeMode = "automation"`；
  - `GET /api/agents/:agentId/threads` 默认过滤 `runtimeMode = "chat"`，避免定时简报刷爆普通聊天列表；
  - 定向读取单条会话（`GET /api/agents/:agentId/threads/:threadId` 及继续对话）允许本人打开自己的 `automation` 会话查看完整过程与追问。
- **常驻授权 API**：
  - `GET /api/agent/automations/{id}/grants`：返回当前已生效授权列表 + 历史曾经批准过但尚未加入白名单的候选工具（`candidates`，从该自动化 `agent_interrupts` 中提取 `decision = 'approved'`）；
  - `POST /api/agent/automations/{id}/grants`：将某个工具加入本条自动化的常驻白名单（校验本人归属与工具合法性，记 Audit Log）；
  - `DELETE /api/agent/automations/{id}/grants/{grantId}`：撤销授权（记 Audit Log）。

### 3. 对话式创建/管理个人自动化（内置工具 + `/schedule` 技能）

- **共享提案 Schema（`packages/shared/src/agent-automations-tools.ts` 或 `schemas/agent-automations.ts`）**：
  - `createMyAutomationProposal`（`name`, `description?`, `agentSlug?`, `triggerType`, `cronExpression?`, `runAt?`, `timezone?`, `prompt`, `accessLevel?`, `carryLastResult?`, `noticeEnabled?`, `emailEnabled?`）与 `automationToolResultMetadataSchema`；
  - `updateMyAutomationStatusProposal`（`automationId`, `automationName`, `status: "enabled" | "paused"`）。
- **后端内置工具（`apps/api/src/modules/agent/automations/tools.ts`）**：
  - `listMyAutomations`（`riskLevel: "read"`, `permission: PERMISSIONS.AGENT_AUTOMATION_LIST`）
  - `createMyAutomation`（`riskLevel: "write"`, `permission: PERMISSIONS.AGENT_AUTOMATION_CREATE`, `auditAction: "agent:automation:create"`）：完整实现 `authorizeApproval`，审批通过后调用 `automationService.save` 创建并同步调度，返回可点击跳转的 `resultMetadata`；
  - `updateMyAutomationStatus`（`riskLevel: "write"`, `permission: PERMISSIONS.AGENT_AUTOMATION_UPDATE`, `auditAction: "agent:automation:status"`）：审批通过后切换状态；
  - 注册到 `builtins.ts`、`apps/api/src/lib/seed.ts`（并同步补充到内置 `copilot` 的工具列表，如有需要通过迁移或 seed 保障现有本地库 `copilot` 也能拥有这 3 个工具，例如在 `0071` 迁移里安全向内置 `copilot` 的 `tools` 数组 `array_append` 补齐缺失的 3 个工具名！）。
- **内置斜杠技能（`packages/agent/skills/schedule/SKILL.md`）**：
  - 声明 `name: schedule`、简洁中英文/标准描述与 `requiredPermissions: [agent:automation:create]`，引导模型先明确缺失的频率/指令/权限等级再发起 `createMyAutomation` 提案。
- **前端对话卡片接入（`apps/admin`）**：
  - 在 `agent-client.ts`、`chat-core.tsx`、`tool-replies.tsx` 中挂载 `createMyAutomation` 和 `updateMyAutomationStatus` 的确认提案卡片与执行结果卡片（含直达 `/agent/automations?automationId={id}` 链接）；
  - 在 `_dashboard/route.tsx` 提供全局轻量事件或上下文能力，允许 `/agent/automations` 的「一句话 AI 创建」弹窗一键打开右侧 Copilot 抽屉并发送带当前浏览器时区的创建指令。

### 4. Admin 前端 UI / UX 全面升级（`apps/admin`）

严格遵循 `apps/admin/AGENTS.md`、`packages/ui/AGENTS.md`（圆角、无障碍、单页不冗余、无横滚、滚动条留白）：

- **列表页 `/agent/automations`（卡片网格 + 末尾虚线「+ 新建」卡）**：
  - 顶部页头：标题、简短说明、有数据时显示带清除按钮的搜索框 + `SegmentedControl`（全部 / 已启用 / 已暂停）+ 「新建自动化」按钮；
  - 主体：多列响应式网格（`grid gap-4 sm:grid-cols-2 xl:grid-cols-3`）：
    - 每张自动化卡片：头部图标 + 名称 + 悬停快捷图标（运行、编辑、删除）；中间展示人类可读频率（或一次性时间）+ Agent 标签 + 权限等级小标签；若 `pausedReason` 存在则显示柔和警示提示；底部展示下次运行时间（或「已结束」）、最近运行状态徽标 + 右下角启停 `Switch`；
    - 网格末尾始终附带一张虚线「+ 新建自动化」卡片；当 0 条数据时，展示清爽的引导头 + 3 个可点击的个人灵感模板快捷芯片 + 虚线新建卡，布局平衡美观。
- **AI-First 创建引导弹窗（`AutomationCreateDialog`）**：
  - 点击「新建自动化」打开 520px 居中轻弹窗：一句话描述框（附 3 个个人灵感快捷填充芯片），主按钮「交给 Copilot 创建」（拉起右侧 Copilot 抽屉），次按钮「手动配置」（打开分 Tab 设置编辑器）。
- **左侧分 Tab 设置式编辑器（`AutomationEditorDialog`）**：
  - 宽度 `sm:max-w-3xl`，高度 `max-h-[82dvh]`，左侧垂直导航 3 个 Tab（基本信息 / 触发计划 / 执行与通知），右侧内容滚动区带合理右留白且禁横滚，固定底栏左侧实时展示「下次运行时间」、右侧「取消 / 保存」；
  - 「基本信息」：名称、目标智能体、执行指令（带可点击插入的变量标签 `{{now}}`、`{{last_success_at}}`、`{{automation_name}}`）、简介；
  - 「触发计划」：频率单选（一次性 / 每天 / 每周（支持多选周几） / 每月 / 每 N 小时 / 自定义 Cron）、时间/日期选择、时区选择、未来执行时间预览；
  - 「执行与通知」：权限级别（只读 / 写前确认 / 自动写入，附清晰说明）、审批超时（小时，非只读时显示）、携带上次简报开关、成功通知开关（站内通知 + 可选标题、个人邮件 + 绑定邮箱 + 可选主题）、单次执行超时（分钟/毫秒友好输入）与防重叠说明。
- **右侧详情抽屉（`AutomationDetailSheet`）**：
  - 顶部：名称 + 频率与时区副标题 + 快捷动作（立即运行、仅试跑、启停、编辑）+ **「常驻授权」弹层按钮**（含候选红点计数，可一键授权或撤销）；
  - 正文上半部：自动暂停警告条（如有）+ 紧凑执行模式标识 + 可折叠指令预览；
  - 正文下半部：**按日期分组的简报时间线**（今天 / 昨天 / 具体日期），每条运行记录展示状态圆点、时间、触发方式、耗时、投递状态、**整块可点击的摘要卡片直达 `/agent/chat?agentId=...&threadId=...`**，支持对运行中/待审批条目查看审批或展开技术详情；通过 URL `?automationId=...&runId=...` 进入时自动打开抽屉并高亮对应 Run！
- **右上角通知铃铛升级（`HeaderNoticeBell`）**：
  - 顶部「待处理」实时区：实时拉取本人待审批 HITL 项（点击直达审批或会话），角标数字合并 `pendingApprovalsCount + unreadNoticeCount`；
  - 下方「历史通知」区：点击带 `actionUrl` 的通知自动标记已读并导航到对应站内路由（如 `/agent/automations?automationId=...&runId=...`），不再强行套普通公告弹窗。
- **三语同步**：完整更新 `zh-CN`、`en-US`、`ja-JP` 词条与 `GLOSSARY.md`（准确反映个人自动化分级授权、常驻白名单与通知双轨设计）。

## Verification & Acceptance Criteria

1. `pnpm openapi:check`、`pnpm format:check`、`pnpm lint`、`pnpm architecture:check`、`pnpm typecheck`、`pnpm i18n:check` 全部通过；
2. 后端集成测试覆盖：`once` 一次性调度与自动结束、`accessLevel` 三档行为（`read_only` 屏蔽写、`confirm` 挂起审批与批准后异步恢复并投递、`auto_write` 自动放行非破坏性写）、`agent_automation_grants` 白名单放行与撤销、防递归自创建、模板变量与 `carryLastResult`、连续失败自动暂停与通知、`runtimeMode = "automation"` 会话列表隔离与定向访问、以及对话工具 `listMyAutomations` / `createMyAutomation` / `updateMyAutomationStatus`；
3. Admin 组件测试覆盖：卡片网格与新建引导弹窗、分 Tab 编辑器、详情抽屉按天时间线与常驻授权操作、以及 `HeaderNoticeBell` 实时待办与通知跳转；
4. 新增迁移 `0071_*.sql` 在测试与本地数据库干净通过。
