# 02: 声明式子 Agent 委派编排

**What to build:** 让管理员能够为一个主 Agent 声明式配置允许委派协作的子 Agent 列表以及最大嵌套深度和单次运行总委派次数上限，使复杂多领域任务可由主 Agent 拆解给对应专业子 Agent 协同处理。委派执行全程在安全治理边界内进行：子 Agent 强制继承调用方 **User** 的 **Authorization Snapshot**、**Data Scope** 与 **AI Metering** 归属，严格禁止自委派或循环委派，并在 **Agent Workspace** 对话流与 `/agent/runs` 运行记录中清晰呈现委派轨迹。

**Blocked by:** 01 (多 Agent 定义管理与 Workspace 切换)

**Status:** ready-for-agent

- [ ] 扩展 `agent_definitions` 配置结构与管理接口支持声明允许委派的已启用子 Agent slug 清单、最大嵌套深度上限与单次运行最大委派次数上限；保存时校验子 Agent 存在且不可配置直接/间接环路或越出编辑者权限范围
- [ ] 运行时在装配主 Agent 时，仅对同时满足“主 Agent 声明允许、子 Agent 处于 `active`、当前 **User** 有权访问该子 Agent”的子集注册委派能力
- [ ] 子 Agent 被调用时严格继承原始请求 **User** 的 **Authorization Snapshot**、**Data Scope**、**Impersonation** 限制与 **AI Metering** 归属，绝不因主 Agent 委派而获得额外权限或绕过配额
- [ ] 运行时强制执行最大嵌套深度与总调用次数硬上限，触发上限或检测到动态循环委派时安全中止并返回清晰错误结果，避免无限递归消耗 Token
- [ ] 对话流与 `/agent/runs` 详情中可见子 Agent 委派调用名称、状态与耗时摘要（不泄露未授权上下文），Admin Agent 定义编辑页支持配置与校验委派列表及限额
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试（涵盖授权委派成功、无权限子 Agent 过滤、深度/次数超限拦截与循环委派拒绝）及 Admin 组件测试验证
