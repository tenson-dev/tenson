# 01: 最小化 Model Assignment 启动与对话能力元数据

**What to build:** 管理员在模型管理中只需配置并分配 `chat` 槽位的单个语言模型（`llm`）即可开启流式对话，不再被强制要求配置 `memory`、`memoryEmbedding` 或 `evaluation` 槽位。管理员可以独立开启或关闭 **Agent Memory**（要求 `memory` 与 `memoryEmbedding` 成对配置或同时关闭）以及模型自动评估（`evaluation` 与抽样率），运行时在对应可选槽位未配置时平滑跳过记忆提取/召回或 LLM-as-a-Judge 抽样，同时保持规则类评估、用户反馈和附件转写不受影响。Account Center 的 **Agent Memory** 面板在记忆能力未启用时给出清晰状态提示，并仍允许 **User** 查看或删除此前已保存的历史记忆。此外，面向对话界面提供轻量化的对话能力元数据查询接口，安全下发当前已启用且可用于对话的 **Agent Model** 清单及其支持的推理强度选项、记忆与语音转写启用状态，严禁泄露任何 **Model Connection** 凭证或上游地址。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 数据库约束与模型场景保存接口允许仅配置 `chat` 槽位，且 `memory` 与 `memoryEmbedding` 必须成对配置或同时置空（仅配其一时返回 400 校验错误）；`evaluation` 置空时同步清理对应槽位与 `samplePercent`
- [ ] 在仅配置 `chat` 槽位的情况下，授权 **User** 可在 **Agent Workspace** 与右侧 Copilot 抽屉正常发起流式对话并完成多轮会话，不因缺少 `memory` / `memoryEmbedding` / `evaluation` 槽位报错
- [ ] 未配置 `evaluation` 槽位时，规则类评估（如权限/范围校验与 **Export Job** 结果）及用户点赞/点踩反馈仍正常入队与上报，仅跳过模型裁判任务
- [ ] 未配置 `memory` + `memoryEmbedding` 时，Account Center 的 **Agent Memory** 面板清晰提示当前未启用自动记忆，同时仍允许 **User** 浏览与删除既有历史记忆
- [ ] 禁用或删除已被任何已启用可选槽位引用的 **Agent Model** 时，保持既有冲突拦截，要求管理员先解除对应 **Model Assignment**
- [ ] 模型管理场景分配弹窗支持独立启停记忆与评估分区，保存后回显准确；对话能力元数据接口返回对话就绪状态、可用对话模型（含显示名与合法推理强度列表）、记忆开关与 ASR 开关，且不包含任何凭证或端点 URL
- [ ] 同步修订或补充 ADR 记录对 ADR-0026 的槽位选填演进，补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 集成测试与 Admin 组件测试验证上述全部行为
