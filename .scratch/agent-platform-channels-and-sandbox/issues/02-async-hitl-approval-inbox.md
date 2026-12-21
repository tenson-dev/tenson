# 02: 站内异步 HITL 审批收件箱、离线通知与超时取消

**What to build:** 打通高风险写操作人工审批（HITL）在自主后台任务或发起人离开对话页后的完整站内异步闭环。当写操作中断挂起时，系统自动记录审批过期时间并在发起方离线或源自自主任务时通过站内 **Notice**（及可选邮件）提醒授权审批人；审批人可在后台新增的“待审批收件箱”中查看工具名、原始参数与剩余有效期，在严格权限复核与幂等保护下执行批准、编辑参数后批准或拒绝，并通过 BullMQ Worker 异步恢复被挂起的 **Agent Run**；超过有效期未处理的中断由周期性清理任务自动取消并写入合规 **Audit Log**。

**Blocked by:** None (can start immediately; 与 01 自主后台 Agent 天然协同)

**Status:** ready-for-agent

- [ ] 扩展 `agent_interrupts` 增加 `expiresAt`（过期时间）与 `notifiedAt`（离线通知时间戳）并生成 Drizzle 迁移；当高风险写工具进入 `pending` 中断且源自后台自主运行或发起方离线时，异步派发站内 **Notice**（及可选邮件）审批提醒
- [ ] 新增受 **Permission**、**Data Scope** 与归属范围过滤的“待审批收件箱”列表与详情接口，以及异步审批决策接口（批准 / 编辑参数后批准 / 拒绝）；所有决策强制复核审批人实时 **Authorization Snapshot**、严禁 **Impersonation**、校验 `pending` 且未过期、沿用既有幂等键防止重放，并通过 BullMQ Worker 安全续跑挂起的 **Agent Run**
- [ ] 注册周期性超时清理任务，自动扫描超过 `expiresAt` 仍处于 `pending` 的中断，将其标记为 `cancelled`、结束对应挂起运行并写入含超时原因的合规 **Audit Log**
- [ ] 在 Admin `/agent/runs` 新增“待审批收件箱”视图（或标签页），支持按待处理/已过期筛选、清晰展示工具名与参数摘要、直接执行批准/编辑参数/拒绝操作，并与运行详情页保持单源同步无冗余信息
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API + Worker 集成测试（覆盖离线通知派发、待审批收件箱隔离、批准/编辑参数/拒绝的幂等异步续跑、**Impersonation** 与越权拦截、超时自动取消与审计记录）及 Admin 组件测试验证
