# 08: MCP `Resources` / `Prompts` 消费与 Per-User OAuth 2.1 授权

**What to build:** 补齐远程 **MCP Tool Source** 对标准 MCP 协议与企业 SaaS 授权场景的完整支持（同时严守 ADR-0024 禁止 `stdio` 的安全红线）：除既有 `Tools` 外，连接测试与发现流程同步发现并支持按白名单治理远端 MCP 服务暴露的 `Resources`（只读数据挂载）与 `Prompts`（结构化提示模板接入 `/` 快捷菜单与服务端解析）；新增 `oauth2` 认证模式，管理员配置 OAuth 2.1 客户端信息与受控回调后，每个 **User** 可在个人中心或首次调用前完成个人最小权限 OAuth 授权、自动刷新令牌并随时一键撤销，令牌按 `userId + serverId` 记录级加密隔离存储。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 扩展 `agent_mcp_servers` 支持 `authMode`（`none` / `static_headers` / `oauth2`）、记录级 AAD 加密的 OAuth 客户端配置、`resourcePolicy` 与 `promptPolicy` 管理员审批白名单，并保持拒绝任何 `stdio` 传输与完整 SSRF 校验
- [ ] 新增 `agent_mcp_user_tokens` 数据表按 `userId + serverId` 绑定记录级 AAD 加密存储个人 OAuth 2.1 访问与刷新令牌（永不回显明文、支持 PKCE 与 `state` 防 CSRF 校验、支持令牌过期自动刷新与一键撤销）
- [ ] 升级 MCP 测试发现接口一并返回远端 `tools`、`resources` 与 `prompts` 列表及既有白名单配置；运行时仅向有权限的 **User** 暴露已批准的只读 `resources` 读取能力与 `prompts` 模板（接入对话 `/` 菜单并由服务端二次校验权限与来源）
- [ ] 当某 **MCP Tool Source** 采用 `oauth2` 模式且当前 **User** 尚未授权或授权已失效时，运行时不泄露任何他人令牌，向前端返回清晰的“需要个人授权”引导提示，允许用户在 Account Center 或引导入口完成 OAuth 授权后继续使用；**Impersonation** **Session** 严禁使用、触发或撤销目标 **User** 的 OAuth 令牌
- [ ] 升级 Admin MCP 控制台与发现抽屉支持分标签审核 `Tools` / `Resources` / `Prompts` 白名单及配置 OAuth 2.1 参数，并在 Account Center 提供已授权外部 MCP 连接状态查看与撤销入口
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过基于本地模拟 MCP + OAuth 2.1 服务器的 API 集成测试（涵盖三类能力发现与白名单拦截、Per-User 令牌隔离与刷新/撤销、**Impersonation** 阻断）及 Admin 组件测试验证
