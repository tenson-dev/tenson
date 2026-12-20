# 02: OpenAI 兼容对外网关

**What to build:** 为外部业务系统与第三方开发者提供行业标准的 OpenAI 兼容对话接口（`/api/v1/chat/completions` 与 `/api/v1/responses`，支持流式 SSE 与非流式 JSON 响应）。调用方携带平台签发的 Bearer **API Key** 并在 `model` 字段中指定平台托管的 Agent slug（如 `copilot` 或自定义 Agent），即可复用该 Agent 的 System Prompt、知识库检索、**Agent Skill**、**MCP Tool Source** 与安全护栏；所有调用严格继承对应 **User** / **Service Account** 的 **Authorization Snapshot**、**Data Scope**、速率限制、**AI Metering** 与 **Audit Log**，并在非交互式网关下安全拒绝需人工审批的写操作工具。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 `/api/v1/chat/completions` 与 `/api/v1/responses` 兼容路由，复用平台既有 Bearer **API Key** 鉴权、**Permission** 子集校验与限流中间件，并要求具备对话 **Permission** 与目标 Agent 访问权
- [ ] 将请求中的 `model` 参数解析为目标已启用 Agent slug，复用统一 `@tenson/agent` 运行时完成推理、知识库检索、工具调用、安全护栏与 **AI Metering** 扣减，并将内部流式与最终响应无损转换为标准 OpenAI SSE / JSON 格式（含 `usage` 与标准错误结构）
- [ ] 强制继承 **API Key** 所属 **User** / **Service Account** 的 **Data Scope** 与 **Permission** 交集，严禁任何越权工具调用；对在非交互式兼容接口中触发的需人工审批写操作工具默认拒绝执行并返回明确原因（或仅在显式允许异步审批时返回待审批状态）
- [ ] 支持客户端断连取消即时中止上游推理并记录完整 **Agent Run** 与 **Audit Log**，绝不向外部调用方泄露内部系统提示、上游网关错误正文或模型凭据
- [ ] 补齐相关错误消息与文档说明，同步 OpenAPI 契约（如纳入公开规范），并通过模拟标准 OpenAI 客户端的 API 集成测试（覆盖流式/非流式、无效或越权 **API Key**、配额超限、HITL 写操作拦截与 **Data Scope** 隔离）验证
