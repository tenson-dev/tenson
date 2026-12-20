# 08: 站内评估/反馈质量看板与离线评测集回归

**What to build:** 让中小规模开源部署无需额外搭建 Phoenix 也能在后台完成完整的 AI 质量观测与回归验证：将规则评估、LLM-as-a-Judge 评分以及 **User** 点赞/点踩反馈在保留可选 Phoenix 推送的同时双写持久化至 PostgreSQL；在站内提供受 **Data Scope** 约束的质量看板（采纳率、规则通过率、裁判得分趋势、按 Agent/模型维度对比）以及脱敏的低分/差评排查队列；同时支持管理员维护离线评测集（测试用例与预期规则/参考标准），并针对指定 Agent 或候选模型一键触发后台批量回归评测并对比不同批次得分变化。

**Blocked by:** 01 (多 Agent 定义管理与 Workspace 切换)

**Status:** ready-for-agent

- [ ] 新增 `agent_evaluations`、`agent_eval_datasets` 与 `agent_eval_runs`（及条目结果）数据表；评估 Worker 在保留既有外部 Phoenix 推送能力的同时，将规则评估、LLM-as-a-Judge 评分与用户反馈双写持久化入库
- [ ] 提供受 `agent:run:list`（及评测管理 **Permission**）与 **Data Scope** 约束的质量聚合接口与低分/差评排查列表接口，坚持既有隐私边界（对敏感字段脱敏、不借评估页面无限制暴露他人原始私人对话全文）
- [ ] 提供离线评测集 CRUD 与批量回归执行接口（通过 BullMQ 异步队列在受控沙箱权限边界下运行并计入 **AI Metering**），支持针对指定 Agent 或目标模型执行评测并保存多轮批次结果以便纵向对比
- [ ] 在 `/agent/runs`（或站内评估控制台视图）提供质量概览看板（采纳率、通过率、得分趋势、按 Agent/模型聚合）、低分排查列表（可关联跳转对应 **Agent Run** 详情）以及离线评测集管理与批次结果对比页面
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过基于真实 PostgreSQL + BullMQ Worker 的 API 集成测试（覆盖双写落库、**Data Scope** 聚合隔离、离线评测批量执行与对比）及 Admin 组件测试验证
