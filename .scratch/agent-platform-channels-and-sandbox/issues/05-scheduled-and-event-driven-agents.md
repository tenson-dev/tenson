# 05: 定时任务与领域事件驱动的自主后台 Agent

**What to build:** 让平台内的 Agent 从“被动等待人工提问”升级为“可按计划巡检与按事件自动响应的自主后台助手”。管理员可在系统 **Scheduled Job** 中选择 Agent 执行处理器，绑定目标 Agent、提示词模板、明确的受限 **Service Account** 执行身份与结果投递目标（**Notice**、**Outbound Webhook** 或已配置 IM 渠道），实现每日审计巡检或周期报表自动汇总；同时支持在后台配置领域事件触发规则（如连续登录失败、关键权限变更或导出任务失败），在冷却期与防自触发递归环的安全护栏下自动唤醒只读归因 Agent 并推送分析报告。

**Blocked by:** 04 (可插拔 IM 机器人渠道框架与多平台适配)

**Status:** ready-for-agent

- [ ] 在系统 **Scheduled Job** 处理器注册表中新增 Agent 执行处理器，强制指定受限 **Service Account** 作为执行身份（绝不以隐式 **Super Admin** 运行），执行结果同步写入 **Agent Run** 与 **Job Log** 并计入 **AI Metering**
- [ ] 新增 `agent_triggers` 领域事件触发规则表与管理接口（监听的允许事件类型白名单、过滤条件、目标 Agent、提示词模板、绑定 **Service Account**、冷却时间 `cooldownSeconds`、每小时最大触发次数配额、投递目标与启停状态），强制编辑权限范围校验与 **Audit Log**
- [ ] 事件订阅与派发链路强制内置冷却窗口、每小时频率硬限额与防自触发递归标记（任何由 Agent 自身产生的事件不得再次触发 `agent_triggers`），彻底杜绝告警风暴与无限递归
- [ ] 支持将自主运行摘要按配置安全投递至站内 **Notice**、已有 **Outbound Webhook** 或已启用的 IM 渠道，投递失败记录明确错误而不掩盖原 **Agent Run** 状态
- [ ] Admin 提供定时任务配置联动与领域事件触发规则管理页面（列表、创建/编辑表单、绑定 **Service Account** 与投递目标选择器、启停、手动测试触发与确认删除）
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API + Worker 集成测试（覆盖定时触发执行、**Service Account** 权限与 **Data Scope** 约束、事件触发冷却与防递归环、多目标投递与 **Job Log** / **Agent Run** 关联）及 Admin 组件测试验证
