# 03: 知识库管理、`pgvector` 基础设施与文档异步切片索引

**What to build:** 引入基于 PostgreSQL `pgvector` 与 BullMQ Worker 的企业级持久化知识库管理模块。拥有知识库管理 **Permission** 的管理员可以创建多个按业务域与保密级别划分的知识库（配置名称、描述、归属 **Department**、可见策略、绑定的 Embedding 模型、可选 Rerank 模型与默认切片参数），直接上传或从受管 **File**（**Standalone File**）批量导入 PDF、Office 文档、Markdown 与纯文本，由后台 Worker 异步完成文本提取、切片与向量化入库。维护者可以实时查看文档索引状态与错误信息、预览文档切片内容、手动重试失败文档、删除过期文档或在切换 Embedding 模型后一键触发全库受控重建索引。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 启用 PostgreSQL `pgvector` 扩展并同步本地开发基础设施配置；新增 `agent_knowledge_bases`、`agent_knowledge_documents` 与 `agent_knowledge_chunks` 表（含全文检索 `tsvector` 列与向量列及合适索引）
- [ ] 在 `agent` 权限模块新增 `agent:knowledge:*`（列表、创建、更新、删除）**Permission** 及审计动作，所有变更接口强制 `blockImpersonation: true`、**Data Scope** 边界校验与 **Audit Log** 记录
- [ ] 知识库文档导入严格复用平台受管 **File** 安全管线（仅允许扫描通过的文件入库，建立 **Attachment Reference** 引用绑定防止原文件误删）；当原文件被隔离或删除时，对应文档与分片即时撤销检索可见性并清理向量数据
- [ ] 独立 BullMQ Worker 异步执行 PDF/Office/Markdown/纯文本解析、可配置切片与 Embedding 向量化（所有 Embedding 调用经受控传输、SSRF 防护并计入 **AI Metering**），持久化每个文档的索引状态、切片数量、错误信息与 Embedding 空间指纹
- [ ] 切换知识库 Embedding 模型时自动标记待重建状态并支持一键受控重建索引，防止不同向量空间混用；支持单文档切片分页预览、失败重试与级联删除清理
- [ ] Admin 提供知识库管理与文档详情页面（知识库列表与 CRUD、文档导入与状态进度、切片预览抽屉、重试/重建与确认删除）
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过基于真实 PostgreSQL（`pgvector`）+ BullMQ Worker 的 API 集成测试与 Admin 组件测试验证
