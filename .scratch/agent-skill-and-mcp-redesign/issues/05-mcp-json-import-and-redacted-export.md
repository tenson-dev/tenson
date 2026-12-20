# 05: MCP Tool Source 标准 `mcpServers` JSON 导入与脱敏清单导出

**What to build:** 打通 **MCP Tool Source** 的社区配置复用与多环境安全迁移：管理员在 MCP 两步抽屉 Step 1 顶部展开“从 JSON 导入”面板，直接粘贴主流文档提供的标准 `{ "mcpServers": { ... } }` 或单服务 JSON 即可自动识别并回填名称、远程地址、传输协议、结构化认证信息及非机密自定义请求头（遇到本地 `stdio` 配置则明确拦截提示）；同时管理员可从 MCP 控制台一键导出自动剔除所有加密凭据与 OAuth 密钥的脱敏 JSON 清单，以便跨环境安全复用配置。

**Blocked by:** 04 (MCP Tool Source 结构化认证、关联智能体与卡片控制台两步抽屉)

**Status:** ready-for-agent

- [ ] 实现纯前端标准 MCP JSON 配置解析器：兼容 `{ "mcpServers": { ... } }` 与单条 `{ "url", "headers", ... }` 格式，按显式类型或 URL 形态自动推断 `http` / `sse` 传输协议，将 `Authorization` / `X-API-Key` 等认证头自动归类到结构化认证区、将其余头保留至非机密自定义请求头区，检测到 `command`（`stdio`）或缺失合法 URL 时给出清晰本地化报错且不自动提交表单
- [ ] 在 MCP 两步抽屉 Step 1 顶部接入折叠式“从 JSON 导入”面板，支持编辑态覆写提醒与一键解析回填
- [ ] 新增后端脱敏 JSON 清单导出接口（`GET /api/agents/mcp-servers/export` 或按单个/批量导出），涵盖 `slug`、`name`、`description`、`transport`、`url`、`authMode`、`authHeaderName`、`customHeaders`、`toolPolicy` 等非机密配置，严禁输出任何明文或密文认证凭据与 OAuth 客户端密钥，并强制 `agent:mcp:list` **Permission**、阻断 **Impersonation** 与记录 **Audit Log**
- [ ] 在 `/agent/mcp` 卡片控制台接入导出脱敏 JSON 清单操作入口
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 JSON 解析器纯逻辑单测、API 集成测试（验证零密钥泄露与权限/模拟登录拦截）及 Admin 组件测试验证
