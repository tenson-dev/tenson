# Agent Automations（个人只读 Agent 自动化工作台）

## Product Positioning & Domain Model

**Agent Automation** 是面向每个后台用户个人的**只读自主 AI 助手**，用于定时整理数据、生成巡检摘要与周期简报，绝不承担跨人系统批处理或无人值守写操作：

1. **纯个人私有（Personal Only）**：
   - 每条自动化严格归属创建者本人（`userId = actor.userId`），列表只看自己的、操作只改自己的；
   - **彻底移除 Service Account（服务用户）、跨人收件人多选与 Outbound Webhook**，零前置准备，打开即建即用；
   - 禁止在 **Impersonation** 会话下查看或操作他人的个人自动化（保护个人隐私与防止借模拟身份埋定时任务）。
2. **运行时强制只读（Read-Only Execution）**：
   - 执行引擎在组装工具时，严格仅允许 `riskLevel === "read"` 的只读工具（包括内置工具、知识库检索、只读 MCP 工具及子 Agent 委托链路），**直接屏蔽所有 `write` / `destructive` 工具、交互式表单与副作用导出工具**；
   - 不会修改业务数据，也不会产生无人处理的 HITL 审批中断；因此无论普通管理员还是 Super Admin 均可安全使用本人实时权限与 **Data Scope**、**AI Metering** 配额执行自己的定时巡检/汇总。
3. **现代 AI 工作台 UI（非传统 DataTable）**：
   - `/agent/automations` 采用**主从分栏 + 简报时间线（Feed 流）**布局（参考设计稿原型），取代沉重的后台 CRUD 表格与抽屉套抽屉；
   - 运行历史直接呈现本次整理生成的**简报摘要**，并支持一键跳转到 `/agent/chat` 打开对应会话继续追问。

同步更新 `GLOSSARY.md` 中的 **Agent Automation** 词条以准确反映上述定位。

## Implementation Decisions

### 1. 数据库 Schema 与增量迁移（`packages/db`）

> **重要**：`packages/db/drizzle/0069_agent-automations.sql` 已应用于本地数据库，**禁止修改或删除 `0069` 及其快照**；必须通过 `drizzle-kit generate` 生成新的增量迁移（`0070_*.sql`）。

- 调整 `agent_automations` 表（`packages/db/src/schema/agent.ts`）：
  - 移除 `departmentId`、`createdBy`、`serviceAccountId` 及相关外键、索引和旧唯一约束；
  - 新增 `userId`: `text("user_id").notNull().references(() => sysUsers.id, { onDelete: "cascade" })`；
  - 唯一约束改为 `unique("agent_automations_user_name_unique").on(t.userId, t.name)`；
  - 索引调整为 `(userId, status)` 与 `(agentSlug)`；
  - `delivery` JSONB 精简为：
    ```ts
    export interface AgentAutomationDelivery {
      notice?: { enabled: boolean; title?: string };
      email?: { enabled: boolean; subject?: string };
    }
    ```
    （不再包含 `recipientUserIds` 与 `webhook`）。
- `agent_runs` 保留 `automationId` 外键及索引，用于关联自动化运行记录与在 `details` 中存储结构化元信息（`summary`、`triggerType`、`skipDelivery`、`deliveryResults`、`toolNames`、`totalTokens` 等）。

### 2. 权限、隐私与只读执行引擎（`packages/shared`、`packages/agent`、`apps/api`）

- **权限控制**：
  - 保留 `agent:automation:list / create / update / delete / run` 权限代码控制模块与功能入口是否对角色开放；
  - 所有个人自动化接口均以 `eq(agentAutomations.userId, actor.userId)` 强制隔离本人数据（Super Admin 也只看和管理自己的个人自动化），并统一开启 `blockImpersonation: true`（包括读取本人自动化与简报历史）。
- **清理 Webhook 耦合**：
  - 从 `packages/shared/src/webhooks.ts` 及相关 i18n/测试中移除 `AGENT_AUTOMATION_EVENT`（`agent.automation.completed`）。
- **运行时实时鉴权（`principal.ts`）**：
  - 运行自动化前通过 `agentPrincipal` 锁定加载 `rule.userId` 的实时 **Authorization Snapshot**；
  - 检查用户未删除、未封禁、部门处于 active（若有）、且拥有 `PERMISSIONS.AGENT_CHAT` 权限及目标 `agentSlug` 可见性；**不再限制 `!snapshot.isSuperAdmin`**（因为运行时已强制只读）。
- **运行时强制只读（`apps/api/src/modules/agent/chat.ts`）**：
  - `createDefinitionRuntime` 支持 `readOnly?: boolean`：
    - 当 `readOnly === true` 时：
      - `profile.tools` 仅保留 `entry.riskLevel === "read" && entry.tool.name !== "exportBannedUsers"`；
      - `profile.forms` 设为 `[]`；
      - `loadTools` 中 MCP 工具仅保留 `entry.riskLevel === "read"`，知识库检索保留（只读），代码沙箱按配置保留（若存在 `riskLevel !== "read"` 一并过滤）；
      - `delegation.tools` 同样强制仅保留 `entry.riskLevel === "read" && entry.tool.name !== "exportBannedUsers"`；
      - `onApproval` 设为 `undefined`；
      - `systemPrompts` 注入只读约束声明以及自动化运行元数据（`automationName`、`triggeredAt`、`localTime`、`timezone`、`lastSucceededAt`）。
- **结果投递（仅发给本人）**：
  - `notice.enabled`：调用 `createNoticeService(db, runtime.eventHub).publishToUsers(userId, [userId], title, summary)` 推送给创建者本人；
  - `email.enabled`：校验创建者本人账号邮箱可用后，通过 `mailer.sendMail` 发送至本人邮箱（若邮件服务未配置或降级，记录 `failed` 原因而不影响 Run 的 `completed` 状态）；
  - `skipDelivery === true`（仅试跑）：所有已开启渠道记为 `skipped`，不发站内通知也不发邮件；
  - 将 `summary`、`deliveryResults`、只读工具名清单与 token/model 元信息写入 `agent_runs.details`（复用或平滑读取现有 run metrics）。

### 3. API 契约（`/api/agent/automations`）

- `GET /api/agent/automations`：返回当前登录用户本人的自动化列表（支持 `keyword`、`status`、`agentSlug` 筛选，分页上限合理，供工作台左侧加载），每项含 `id`、`name`、`description`、`agentSlug`、`agentName`、`cronExpression`、`timezone`、`prompt`、`delivery`、`status`、`timeoutMs`、`overlapPolicy`、`nextRunAt`、`lastTriggeredAt`、`lastSucceededAt`、`lastRun`（`runId`、`status`、`startedAt`）。
- `GET /api/agent/automations/options`：返回当前用户可见的 `agents`、`defaultTimezone` 与当前用户邮箱 `userEmail`（不再返回 `serviceAccounts` 和 `recipients`）。
- `GET /api/agent/automations/cron-preview`：按 `expression` + `timezone` 返回未来 5 次触发时间。
- `GET /api/agent/automations/{id}`：仅允许本人查看详情。
- `GET /api/agent/automations/{id}/runs`（**新增本人专属简报历史接口**，需 `AGENT_AUTOMATION_LIST` 且 `blockImpersonation: true`，校验 `automation.userId === actor.userId`）：
  - 分页返回该自动化按时间倒序的简报卡片数据：
    `runId`、`threadId`、`agentId`、`status`、`startedAt`、`finishedAt`、`durationMs`、`triggerType`、`skipDelivery`、`summary`（可空字符串，个人简报摘要）、`deliveryResults`、`modelId`、`modelName`、`totalTokens`、`toolNames`。
  - 跨人的运维控制台 `/api/agent/runs` 与 `/api/agent/runs/{runId}` **严禁返回 `summary`**，保持既有运维隐私红线不变。
- `POST /api/agent/automations`、`PATCH /api/agent/automations/{id}`、`PATCH /api/agent/automations/{id}/status`、`DELETE /api/agent/automations/{id}`、`POST /api/agent/automations/{id}/run`（支持 `{ skipDelivery?: boolean }`）。

### 4. Admin 前端实现（`apps/admin`）

严格遵循 `apps/admin/AGENTS.md`、`packages/ui/AGENTS.md` 与原型交互设计：

- **工作台布局（`/agent/automations`）**：
  - 抛弃传统 `ServerDataTable`，实现**主从分栏工作台（`lg:grid-cols-12`）**：
    - **页面顶部**：标题「我的自动化」+「仅个人 · 只读执行」徽标 + 副标题说明 + 右侧「新建自动化」按钮；模拟身份模式下展示清晰提示（不可查看/操作他人个人自动化）。
    - **左侧栏（`lg:col-span-4`）**：关键词搜索框 + 状态切换（`SegmentedControl`：全部 / 已启用 / 已暂停）+ 个人自动化卡片列表（展示名称、Agent 徽标、人类可读频率、右上角启停 `Switch`、最多两行简介、最近运行状态圆点与时间、下次触发时间）；加载中用 `<Skeleton>`，空态引导新建。
    - **右侧主视图（`lg:col-span-8`）**：
      - **规则摘要卡（单源不冗余）**：名称、Agent 徽标、状态徽标、操作按钮（`立即运行`、`仅试跑`、`编辑`、`删除`，运行/试跑/删除配 `ConfirmActionDialog`）、一行紧凑元信息（调度频率与时区、下次触发、通知方式）、以及 `<Collapsible>` 可折叠的「执行指令（Prompt）」。
      - **简报历史时间线（Feed 卡片流）**：直接调用 `GET /api/agent/automations/{id}/runs`（支持自动轮询刷新与分页加载）；每张卡片直接渲染执行时间、触发方式徽标（定时 / 手动 / 仅试跑）、状态徽标、耗时、通知送达徽标（站内通知 / 个人邮件）、**正文直接展示整理生成的简报摘要**、底部提供「**在对话中查看完整记录**」（带 `agentId` 和 `threadId` 跳转 `/agent/chat`）与 `<Collapsible>` 折叠的「技术详情」（模型与 Token 用量、只读工具清单、会话 ID）。
      - **无运行记录空态**：展示友好空态并提供「仅试跑一次」快捷按钮。
      - **窄屏响应式**：在 `< lg` 时合理适配主从浏览体验。
- **会话深链支持（`/agent/chat` & `AgentWorkspace`）**：
  - 为 `/agent/chat` 路由增加可选 search 参数 `agentId` 和 `threadId`，`AgentWorkspace` 挂载时自动切换到指定 Agent 并选中该 Thread，实现从简报卡片一键直达对话继续追问。
- **极简新建 / 编辑弹窗（`AutomationForm`）**：
  - 顶部 `<Alert>` 说明个人私有与严格只读模式；
  - 字段仅包含：名称、目标智能体、简介（可选）、调度频率（每天/每周/每月/每 N 小时/自定义 Cron + 时区 + 未来 5 次实时预览骨架）、执行指令 Prompt、结果通知（仅「站内通知」+ 可选标题、「个人邮件（显示当前账号邮箱）」+ 可选主题）、`<Collapsible>` 高级设置（超时时间 + 防重叠说明）。
- **清理旧耦合与三语同步**：
  - 删除 `automation-sheet.tsx`（已被主从右侧视图替代）及不再需要的跨人/Webhook/服务用户词条与引用；
  - 同步更新 `zh-CN`、`en-US`、`ja-JP` 三语词条，确保 `pnpm i18n:check` 通过；
  - 更新组件测试（`automations.test.tsx`、`runs.test.tsx`）与后端集成测试（`agent-automations.test.ts`），重点验证个人私有隔离、Super Admin 不可看他人个人自动化、Impersonation 拦截、运行时强制屏蔽写工具（含委托链路）、仅向本人投递通知/邮件、以及 `/api/agent/automations/{id}/runs` 简报返回。

## Verification & Acceptance Criteria

1. `pnpm openapi:check`、`pnpm i18n:check`、`pnpm architecture:check`、`pnpm format:check`、`pnpm lint`、`pnpm typecheck` 全部通过；
2. 后端集成测试（含个人隔离、只读工具强拦截、试跑跳过投递、个人通知与邮件投递、简报历史接口）全部通过；
3. Admin 组件测试（含主从分栏、简报卡片展示、一键跳转 `/agent/chat`、极简表单与频率切换）全部通过；
4. 新增迁移 `0070_*.sql` 在本地数据库成功执行。
