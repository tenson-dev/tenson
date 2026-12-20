# 06: MCP `Resources` / `Prompts` 消费与 Per-User OAuth 2.1 授权

**What to build:** 补齐远程 **MCP Tool Source** 对完整 MCP 协议与企业 SaaS 个人最小权限授权的支持（严守 ADR-0024 禁止 `stdio` 的安全红线）：在两步抽屉 Step 2 的连接测试与能力发现流程中同步发现并按白名单治理远端 MCP 服务暴露的 `Resources`（只读数据挂载）与 `Prompts`（结构化提示模板接入对话 `/` 快捷菜单）；同时在 Step 1 开放 `oauth2` 认证模式，管理员配置 OAuth 2.1 客户端信息后，每个 **User** 可在个人中心或对话引导入口完成个人最小权限 OAuth 授权、自动刷新令牌并随时一键撤销，令牌按 `userId + serverId` 记录级 AAD 加密隔离存储。

**Blocked by:** 04 (MCP Tool Source 结构化认证、关联智能体与卡片控制台两步抽屉)

**Status:** ready-for-agent

- [ ] 扩展 `agent_mcp_servers` 激活 `authMode: "oauth2"`（含记录级 AAD 加密存储的 OAuth 2.1 客户端配置与受控回调参数）以及 `resourcePolicy`、`promptPolicy` 管理员审批白名单，持续拒绝任何 `stdio` 传输并保持完整 DNS-pinning SSRF 校验
- [ ] 新增 `agent_mcp_user_tokens` 数据表按 `userId + serverId` 绑定记录级 AAD 加密存储个人 OAuth 2.1 访问与刷新令牌（支持 PKCE、`state` 防 CSRF、过期自动刷新与一键撤销，永不明文回显），严格禁止 **Impersonation** **Session** 使用、发起或撤销目标 **User** 的个人令牌
- [ ] 升级 MCP 测试发现接口一并返回远端 `tools`、`resources` 与 `prompts` 清单及既有白名单策略；运行时向有权限的 **User** 暴露已批准的只读 `resources` 读取能力，并将已批准的 `prompts` 模板接入对话 `/` 快捷菜单且在服务端二次校验权限与来源
- [ ] 当某 **MCP Tool Source** 采用 `oauth2` 模式且当前 **User** 尚未授权或授权失效时，运行时绝不泄露他人令牌，向前端返回清晰的个人授权引导入口，允许在个人中心或对话提示中完成 OAuth 授权后继续使用
- [ ] 升级 MCP 两步抽屉 Step 1 支持 OAuth 2.1 配置与授权状态展示、Step 2 支持分标签审核 `Tools` / `Resources` / `Prompts` 白名单，并在 Account Center 提供已授权外部 MCP 连接状态查看与撤销入口
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过基于本地模拟 MCP + OAuth 2.1 服务器的 API 集成测试（涵盖三类能力发现与白名单拦截、Per-User 令牌隔离与刷新/撤销、**Impersonation** 阻断）及 Admin 组件测试验证
