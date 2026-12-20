# 03: 可嵌入 Web Widget 挂件与 Trusted Origin 治理

**What to build:** 让管理员能够将平台内托管的指定 Agent 以轻量化聊天气泡挂件的形式一键嵌入其他内部门户或业务系统。管理员在后台配置每个 Widget 绑定的 Agent、允许嵌入的 **Trusted Origin** 白名单、主题样式与欢迎语、鉴权模式（复用既有登录 **Session** Cookie 或受控短生命周期签发令牌）及独立速率限制，并复制嵌入代码；外部宿主页面仅在命中白名单 **Trusted Origin** 时才能加载与交互，且严格隔离内部管理 API。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 `agent_widgets` 数据表（唯一标识、名称、绑定 Agent slug、允许嵌入的 **Trusted Origin** 列表、外观与欢迎语配置、鉴权模式、限流阈值、启停状态）与对应管理 **Permission**（强制 `blockImpersonation: true` 与 **Audit Log**）
- [ ] 新增面向 Widget 的受控加载与令牌签发端点，严格校验请求 `Origin` / `Referer` 命中白名单 **Trusted Origin**，并下发精确的 CORS 与 CSP `frame-ancestors` 响应头，拒绝任何未授权来源嵌入或跨源调用
- [ ] 独立构建轻量化可嵌入 Web Widget 挂载产物（支持浮窗开关、流式对话、来源引用卡片与基础错误提示），在停用 Widget、来源未授权或令牌过期时展示友好受限提示且不暴露内部管理接口
- [ ] Admin 提供 Widget 管理页面（列表、创建/编辑抽屉、**Trusted Origin** 白名单校验、启停开关、实时预览与一键复制嵌入脚本片段）
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试（涵盖白名单放行/拒绝、令牌签发过期、停用拦截与限流）及 Admin / Widget 挂载组件测试验证
