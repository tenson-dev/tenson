# 04: MCP Tool Source 结构化认证、关联智能体与卡片控制台两步抽屉

**What to build:** 消除 **MCP Tool Source** 原本“弹窗建停用 → 另一抽屉测并审工具 → 再回弹窗启用”的三段割裂流程，重构为与智能体定义和技能目录一致的卡片网格与两步一体化右侧抽屉。管理员在第一步完成基本信息、关联 **Agent Definition**、传输协议与地址、结构化认证（无认证 / 凭证请求头，并为后续 OAuth 2.1 预留 `authMode` 结构）、独立非机密自定义请求头（半填行明确校验报错）以及折叠的秒级超时与 **Permission** 门槛配置；点击“保存并下一步”后抽屉不关闭，原地切换为编辑态进入第二步自动测试连接并审核工具白名单与只读/写入风险等级，列表卡片支持快捷启停与点击工具数直达第二步。

**Blocked by:** None (can start immediately; 建议按交付顺序在阶段一 01–03 完成后推进)

**Status:** ready-for-agent

- [ ] 扩展 `agent_mcp_servers` 数据结构与 OpenAPI 契约：新增 `authMode`（支持 `none` / `header`，预留 `oauth2` 演进位）、非机密认证头名 `authHeaderName` 与独立非机密 `customHeaders`；认证密钥继续通过记录级 AAD 加密存储与密钥轮换机制保护且永不明文回显，报错与日志继续自动清洗凭据值；保持严格拒绝 `stdio` 与完整 DNS-pinning SSRF 校验
- [ ] 补齐多 **Agent Definition** 装配与快捷启停契约：创建与更新均校验并持久化 `agentIds`（不再由前端硬编码 `["copilot"]`），提供轻量状态切换接口或清晰支持卡片快捷启停，全部写操作强制 `agent:mcp:*` **Permission**、**Authorization Snapshot** 反越权、**Impersonation** 阻断与 **Audit Log** 差异记录
- [ ] 重构 `/agent/mcp` 列表页为卡片网格：顶部状态、传输协议筛选与搜索；每张卡片展示名称与 `slug`、传输协议、简介、关联智能体标签、最近连接状态、认证方式摘要、可点击直达抽屉第二步的“已启用 X / Y 工具”徽章、快捷启停开关与末尾虚线“新增工具源”卡片
- [ ] 合并原有创建/编辑弹窗与工具发现抽屉为一个两步右侧 `Sheet` 抽屉：Step 1 含结构化认证分段控件（支持头名引导、密钥显隐切换及编辑态保留/替换/清空）、独立自定义请求头动态行（对只填键或只填值显式报错而非静默丢弃）、**Agent Definition** 多选与折叠高级配置（超时改用秒为单位 + `PermissionSelector`）；保存成功后不关闭抽屉并自动进入 Step 2 触发连接测试与工具清单发现，逐项审核工具启用与“只读 / 写入（需审批）”策略并支持一步保存生效
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过基于本地模拟 HTTP/SSE MCP 服务器的 API 集成测试与 Admin 组件测试验证
