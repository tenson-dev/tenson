# 04: Scheduled Job 与 Notice 查询及人工审批写操作工具

**What to build:** 为 Copilot 补齐 **Scheduled Job** 与 **Notice** 两个高频运维域的查询与受控变更能力。授权 **User** 可查询定时任务列表、启停状态与近期失败 **Job Log** 摘要，以及检索已发布或草稿 **Notice**；当 **User** 明确要求立即运行某项定时任务或创建/更新通知草稿时，助手生成带完整目标与参数差异预览的人工审批（HITL）中断卡片，经 **User** 明确批准（可选修改受控参数）后才执行对应写操作并在写后停止本轮工具循环，同步记录关联 `interruptId` 的合规 **Audit Log** 与 **Agent Run** 记录。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 **Scheduled Job** 状态及近期失败 **Job Log** 只读查询工具（摘要脱敏、限量返回、遵循任务查看 **Permission**）与 **Notice** 列表/详情检索只读工具（遵循通知查看 **Permission**）
- [ ] 新增“触发 **Scheduled Job** 单次立即执行”提案工具，强制 `needsApproval: true`、`riskLevel: "write"` 且遵守 `stopAfterWrite`，仅对具备任务执行 **Permission** 的 **User** 可见与可执行
- [ ] 新增“创建或更新 **Notice** 草稿”提案工具，强制 `needsApproval: true`、`riskLevel: "write"` 且遵守 `stopAfterWrite`，仅对具备通知创建/更新 **Permission** 的 **User** 可见，默认仅操作草稿或明确标注发布影响范围
- [ ] 前端对话流中为两项审批提案提供清晰的审批卡片（展示目标任务名/通知标题、内容与参数预览、允许在受控范围内编辑参数、支持批准与拒绝原因输入）及执行结果回执卡片，在 **Agent Workspace** 与 Copilot 抽屉中表现一致
- [ ] 批准、拒绝、参数编辑与实际写入均通过既有幂等恢复与 **Authorization Snapshot** 二次校验，**Impersonation** **Session** 严禁执行，且所有审批决策可在 `/agent/runs` 与 `/logs/audit` 双向追溯
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI / 共享 Schema，并通过 API 集成测试（涵盖查询、提案挂起、拒绝、批准执行、幂等重放与越权拦截）及 Admin 审批卡片组件测试
