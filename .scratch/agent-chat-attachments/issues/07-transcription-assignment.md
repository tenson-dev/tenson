# 07: 配置附件转写模型

**What to build:** 拥有模型更新权限的管理员能在现有用途配置中选择、改派或清空附件转写模型。没有转写配置时，原有对话、记忆与评测不受影响。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

对应规格中的用户故事 7、15、19，主验收场景 17。

- [ ] 同步扩展 ADR-0026 与 GLOSSARY 的 Model Assignment 定义。保留 chat、memory、memoryEmbedding、evaluation 四项必配，新增可选 attachmentTranscription。沿用已有 asr 类型、菜单、模型和连接。
- [ ] 迁移只扩展槽位和数据库约束，不为已有数据选择模型。转写行不设置 api 或 reasoningEffort。尚未配置整组用途时 scenes 为 null，已有四项时 attachmentTranscriptionModelId 明确返回 null。
- [ ] 管理员以 agent:model:update 在同一面板保存整组选择。生成客户端使用必传可空字段，按 sceneModelIds 与类型过滤。只接受启用且具备对应转写协议的模型。注册、发现或测试模型不自动分配。
- [ ] 用途保存、目录和变更校验一致。按固定顺序锁定模型，整组保存或回滚，清空时实际移除槽位并审计。被引用的模型不能直接停用、删除或改成不合规类型。
- [ ] 运行时随对话和记忆同一快照读取可选项，评测仍独立解析。没有 ASR 不阻断原四项或历史操作。此单交付配置行为，音视频的实际处理由 08 验收。
- [ ] 用仅有原四项的数据库验迁移、并发停用、错误类型、改派、清空、审计及纯文字运行。浏览器验证筛选、回显、权限、失败保留选择和三语言。检查 OpenAPI 同步与受影响包类型。
