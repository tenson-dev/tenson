# 05: Agent Memory 持久化向量存储演进

**What to build:** 将个人 **Agent Memory** 的底层存储从仅依赖 Redis Hash（召回时全量拉取计算）平滑演进为基于 PostgreSQL `pgvector` 的持久化向量存储，消除 Redis 内存淘汰丢数隐患并支持规模化语义召回；同时为已部署的既有环境提供兼容双读与按需迁移路径，完整保留 ADR-0023 所确立的每 **User** / **Session** / **API Key** 严格隔离、**Impersonation** 不可查删、以及 Account Center 个人记忆列表查看与删除体验。

**Blocked by:** 03 (知识库管理、`pgvector` 基础设施与文档异步切片索引)

**Status:** ready-for-agent

- [ ] 新增持久化 **Agent Memory** 数据表（基于 `pgvector` 存储事实文本、向量列、Embedding 空间标识及归属维度：`userId`、`apiKeyId`、`tenantId` 与时间戳索引），严格隔离不同归属边界
- [ ] 实现基于 PostgreSQL `pgvector` 的记忆召回、提取核对更新与删除适配，支持在 Embedding 模型或端点变更时沿用既有按需重算向量与计量语义，且在 Account Center 查看或删除记忆时绝不触发外部模型调用
- [ ] 提供与历史 Redis 记忆的平滑双读或首次访问自动迁移路径，保证升级前后用户已有记忆不丢失且支持幂等删除
- [ ] 严格保持 **Impersonation** **Session** 禁止召回、写入、查看或删除目标 **User** 个人记忆的安全边界
- [ ] 通过基于真实 PostgreSQL（`pgvector`）的 `@tenson/agent` 存储测试与 API 集成测试验证持久化召回、修正覆盖、跨用户/跨 API Key 隔离、旧 Redis 数据迁移及 Account Center 删查行为
