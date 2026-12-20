# 06: 原生 Anthropic / Gemini 协议适配与主备 Fallback 容灾

**What to build:** 打破当前对话运行时仅限 OpenAI 兼容协议和单点模型绑定的限制：在运行时层补齐原生 Anthropic（Messages 协议，支持流式输出、工具调用与原生推理思考）与原生 Gemini 流式协议适配器，使管理员可直接将已注册的 Anthropic 与 Gemini 语言模型分配到对话、记忆、评估与自定义 Agent 场景中；同时支持为语言模型槽位及自定义 Agent 配置有序的备选模型故障转移链（Fallback Chain），当主模型在向客户端写出首块内容之前遇到 429 限流、5xx 故障或连接超时，运行时自动平滑切换至下一个可用备选模型并在 **Agent Run** 中记录实际命中的模型与降级原因。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 扩展 `@tenson/agent` 服务端适配器工厂支持原生 Anthropic（Messages）与原生 Gemini 流式协议（覆盖文本流、思考分片、工具调用与 Token 用量统计），所有上游请求统一经过既有受控 `fetch`、SSRF 防护与加密凭证注入
- [ ] 更新 `agent_model_apis` 枚举与模型场景支持校验，允许原生 `anthropic` 与原生 `gemini` 模型合法分配到语言模型场景及自定义 Agent（同时保留 OpenAI Responses 与 Chat Completions 兼容）
- [ ] 扩展 `agent_model_assignments` 与 Agent 模型配置支持有序 `fallbackModelIds` 列表及单次尝试超时配置；禁用或删除仍被备选链引用的 **Agent Model** 时按既有规则提示先解除引用
- [ ] 实现首字前自动故障转移逻辑：在尚未向 SSE 客户端输出首块有效内容前，若上游返回 429/5xx、网络故障或超时，按序切换至下一个已启用备选模型；一旦已向客户端写出首块内容则不静默切换拼接，避免产生损坏回复
- [ ] 将本次 **Agent Run** 实际命中的模型 ID 与故障转移原因摘要记录至 `agent_runs.details` 并在 `/agent/runs` 详情抽屉展示；Admin 场景配置与 Agent 模型表单支持配置并排序备选模型链
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过单一传输边界协议测试、本地模拟上游故障注入 API 集成测试与 Admin 组件测试验证
