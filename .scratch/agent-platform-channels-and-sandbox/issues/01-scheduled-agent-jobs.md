# 01: Scheduled Job 自主后台 Agent 任务

**What to build:** 在平台既有 **Scheduled Job** 处理器注册表中新增自主 Agent 执行处理器，使管理员能够按 Cron 周期调度指定 **Agent Definition** 在后台自动完成巡检、审计汇总或周期报表任务。任务强制绑定明确的受限 **Service Account** 身份（严禁以隐式 **Super Admin** 运行），完整遵循该账号的 **Authorization Snapshot**、**Data Scope**、**AI Metering** 与工具白名单，执行记录双向关联 **Agent Run** 与 **Job Log**，并将结果摘要安全投递至站内 **Notice**、**Outbound Webhook** 或邮件。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 在 `apps/api/src/modules/jobs/registry.ts` 注册自主 Agent 任务处理器及严格 Zod payload 校验（目标已启用 **Agent Definition** slug、提示词模板、绑定的受限 **Service Account** ID、结果投递配置：`notice` / `webhook` / `email`），补齐 `validationMessage` 本地化报错
- [ ] 在 **Scheduled Job** 创建、更新与手动触发链路中校验治理边界：操作者必须具备目标 **Agent Definition** 访问权且所选 **Service Account** 的 **Permission** 不超出操作者自身范围（防止低权管理员借高权定时任务提权），严格阻断 **Impersonation** 并记录脱敏 **Audit Log**
- [ ] 后台执行复用统一 `@tenson/agent` 运行时（以绑定 **Service Account** 身份解析实时 **Authorization Snapshot** 与 **Data Scope**，扣减 **AI Metering**），将关联 `runId` / `threadId`、执行状态与脱敏摘要写入 **Job Log** 并完整落库 **Agent Run**
- [ ] 支持将运行摘要按配置安全投递至站内 **Notice**、已有 **Outbound Webhook**（沿用签名与 SSRF 防护）或邮件；投递失败记录明确错误且不掩盖原 **Agent Run** 成功状态
- [ ] Admin 定时任务表单支持选择 Agent 处理器时展示结构化配置区（选择 **Agent Definition**、受限 **Service Account**、提示词模板与投递目标），并在 **Job Log** / `/agent/runs` 间提供直达关联查看
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API + Worker 集成测试（涵盖定时与手动触发、**Service Account** 权限与 **Data Scope** 约束、反越权治理、**Notice**/**Webhook** 投递与 **Job Log**/**Agent Run** 关联）及 Admin 组件测试验证
