# 09: 浏览器语音直录转写输入

**What to build:** 当管理员已配置有效的 `attachmentTranscription`（ASR）**Model Assignment** 且当前浏览器环境支持录音 API 时，**User** 可在 **Agent Workspace** 与 Copilot 抽屉的输入框旁点击麦克风按钮直接录制语音，停止录音后由服务端复用既有 ASR 模型凭证与安全传输管线快速转写为文本并自动回填至输入框（保留已有输入内容，供 **User** 二次检查编辑后再决定是否发送）。当管理员未配置 ASR 模型或当前浏览器不支持录音时，界面优雅隐藏麦克风入口且不产生控制台报错；录音权限被拒绝、超时或转写失败时给出清晰的本地化反馈并允许重试。

**Blocked by:** 01 (最小化 Model Assignment 启动与对话能力元数据)

**Status:** ready-for-agent

- [ ] 新增受 `agent:chat` 保护且 `blockImpersonation: true` 的短期语音直录转写端点，复用既有 `attachmentTranscription` **Model Assignment**、凭证解析、SSRF 防护与统一转录协议，不要求先持久化为长期附件
- [ ] 转写端点严格校验音频 MIME 类型白名单、最大文件体积与时长上限，并纳入 **AI Metering** 与速率限制；当未配置 `attachmentTranscription` 槽位时返回明确的不可用错误码，绝不泄露上游网关错误正文或凭证
- [ ] 前端依据对话能力元数据中的 ASR 可用标识与浏览器录音能力检测决定是否展示麦克风按钮；支持开始录音（展示录制中状态与计时）、取消录音、停止并提交转写，转写完成后将文本追加/填入输入框并保持焦点可编辑
- [ ] 妥善处理麦克风权限拒绝、设备不可用、录音过长、网络中断与服务端转写失败等异常场景，展示清晰的本地化提示并确保流媒体轨道（MediaStream tracks）在停止、取消或组件卸载时完全释放
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试（覆盖未配置 ASR 拒绝、格式/超限校验、成功转写与计量、**Impersonation** 拦截）及 Admin 组件测试（覆盖入口按能力显隐、录音状态流转与错误恢复）
