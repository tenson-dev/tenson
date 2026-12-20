# 04: 可插拔 IM 机器人渠道框架与多平台适配

**What to build:** 建立统一可插拔的 IM 机器人渠道接入框架，首批支持飞书、钉钉、企业微信、Slack 与 Telegram Webhook 接入，使团队成员可在日常 IM 私聊或群聊 `@机器人` 中直接与平台托管的授权 Agent 对话。管理员在后台管理渠道配置（凭据与验签密钥采用记录级字段加密存储且永不回显）并绑定目标 Agent 与身份映射策略；所有入站 Webhook 强制验签与防重放、映射并校验对应平台 **User** 的 **Authorization Snapshot** 与 **Data Scope**，经由 BullMQ 异步执行 Agent 并将带来源引用摘要的回复安全回写至对应 IM 会话。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 `agent_channels` 配置表（渠道类型 `feishu` / `dingtalk` / `wecom` / `slack` / `telegram`、绑定 Agent slug、记录级 AAD 加密凭据与签名密钥、身份绑定策略、启停状态）与外部会话映射表（外部通道会话键 → `agent_threads.id`），并新增对应管理 **Permission** 与 **Audit Log**（严禁记录明文凭据）
- [ ] 抽象统一 `ChannelAdapter` 契约与 BullMQ 异步消费管线，实现飞书、钉钉、企业微信、Slack 与 Telegram 的入站签名校验、时间戳防重放与事件归一化解析，避免阻塞 IM 平台 Webhook 超时窗口
- [ ] 实现外部发送者身份到平台 **User** 的安全映射与鉴权：未绑定平台 **User**、已禁用用户或无对话/目标 Agent 访问权的发送者一律被明确拒绝且不泄露任何内部信息；已授权用户的多轮上下文按 IM 会话维度持久化延续，且完整遵守 **Data Scope**、安全护栏与 **AI Metering**
- [ ] 所有出站消息与分段/卡片更新均经统一 SSRF 防护与加密凭据注入发送，回复自动附带知识库来源引用摘要并支持渠道级统一出站投递接口供后续自主任务与审批复用
- [ ] Admin 提供 IM 渠道管理页面（列表、新建/编辑表单、展示 Webhook 回调地址与仅配置状态不含明文密钥的凭据轮换、启停与确认删除）
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过基于本地模拟 IM 端点的 API + Worker 集成测试（涵盖各平台验签成功/失败、防重放、未绑定身份拦截、异步回复回写与会话延续）及 Admin 组件测试验证
