# 01: 可配置 Input/Output 安全护栏（Guardrails）

**What to build:** 让合规与安全管理员能够在后台配置并动态启停面向 Agent 的输入/输出安全护栏规则（包括自定义敏感词库、正则 PII 脱敏或阻断规则、内置 Prompt Injection 启发式/分类检测规则，以及全局或指定 Agent 的生效范围与优先级）。规则挂接在 `@tenson/agent` 统一运行时的输入与流式/最终输出边界，使后台对话、OpenAI 兼容网关、嵌入式 Widget、IM 渠道与自主后台任务一致受保护，所有拦截与脱敏动作自动记入 **Audit Log** 与评估数据表。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 `agent_guardrails` 数据表（规则类型 `input` / `output`、匹配模式 `keyword` / `regex` / `prompt_injection`、动作 `block` / `redact` / `warn`、作用范围全局或指定 Agent、优先级、启停状态及审计时间戳）与对应管理 **Permission**
- [ ] 在 `@tenson/agent` 运行时入口（用户消息进入模型前）与输出边界（含跨分片拼接检测）挂载统一护栏中间件：命中 `block` 时安全中止并返回脱敏后的明确拦截说明；命中 `redact` 时在持久化与下发前完成替换脱敏；命中 `warn` 时放行并记录告警
- [ ] 所有护栏阻断与脱敏事件同步记录合规 **Audit Log** 与站内评估记录（绝不记录未脱敏原始机密内容），并确保规则变更对后续 **Agent Run** 即时生效且阻止 **Impersonation** 修改规则
- [ ] Admin 提供安全护栏管理页面（列表、规则新建/编辑抽屉、正则表达式合法性与 ReDoS 防护校验、在线测试样例预览、启停与确认删除）
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试（涵盖输入阻断、流式输出跨分片脱敏、按 Agent 范围生效与审计落库）及 Admin 组件测试验证
