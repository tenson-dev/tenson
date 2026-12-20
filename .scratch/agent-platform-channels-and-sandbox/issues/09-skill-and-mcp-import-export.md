# 09: Agent Skill 与 MCP Tool Source 标准化导入导出

**What to build:** 打通开源社区资产复用与多环境安全迁移能力：管理员可以将平台内的 **Agent Skill** 导出为标准 Markdown（YAML Frontmatter 元数据 + Markdown 正文 / `SKILL.md`）单文件或合集包，也可以上传外部 `SKILL.md` 文件在预览校验后批量导入；同时支持将 **MCP Tool Source** 导出为自动剔除所有加密请求头与 OAuth 密钥的脱敏 JSON 清单，或从外部 JSON 清单及内置常用社区模板向导导入新源。为保障生产安全，所有导入的技能与 MCP 源强制初始为 `disabled`，严格校验编辑者权限范围（MCP 导入后须显式完成连通性测试与工具白名单确认方可启用），全程记录合规 **Audit Log**。

**Blocked by:** 08 (MCP `Resources` / `Prompts` 消费与 Per-User OAuth 2.1 授权)

**Status:** ready-for-agent

- [ ] 新增 **Agent Skill** 标准化导出与导入预览/提交接口：支持标准 `SKILL.md`（YAML Frontmatter 含 slug、名称、描述、所需 **Permission** 等 + 正文）解析与序列化，严格拦截保留内置 slug、超长内容、非法权限码及越出编辑者 **Authorization Snapshot** 的权限声明，导入条目强制初始 `status: "disabled"`
- [ ] 新增 **MCP Tool Source** 脱敏 JSON 清单导出与导入接口（涵盖 `transport`、`url`、`authMode`、`authHeaderNames`、`toolPolicy` / `resourcePolicy` / `promptPolicy` 结构），导出时严禁包含任何明文或密文凭据及 OAuth 客户端密钥；导入时执行 SSRF 与协议校验（继续拒绝 `stdio`）、强制初始 `status: "disabled"` 且未测试确认前禁止直接启用
- [ ] 提供精选开源常用 MCP / Skill 模板预设清单供管理员在导入向导中一键选择预填（仅包含公开非机密元数据与端点模板，不硬编码私有密钥）
- [ ] 所有导入与导出写操作均强制对应管理 **Permission**、拒绝 **Impersonation** 并写入不含敏感凭据的 **Audit Log**
- [ ] 在 `/agent/skills` 与 `/agent/mcp` 管理页面补齐导出按钮与分步导入对话框（文件上传/粘贴、冲突策略提示、权限与安全摘要预检、确认导入并引导测试启用）
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试（覆盖往返导出导入、密钥零泄露、默认禁用、越权与 `stdio`/SSRF 拦截）及 Admin 组件测试验证
