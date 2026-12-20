# 01: Agent Skill 完整技能包底座、本地上传导入与卡片控制台

**What to build:** 端到端重塑 **Agent Skill** 的存储底座与管理体验：清空旧的手工纯文本技能记录，建立面向 Agent Skills 开放标准的完整技能包目录与文件树存储（完整保留 `SKILL.md`、`references/`、`assets/`、`scripts/` 与 `bundleSha256`，不强依赖外部对象存储或预先部署沙箱）；管理员在 `/agent/skills` 的卡片网格中浏览内置只读技能（`dept-audit-export`）与工作区目录技能，可直接快捷启停，并通过两步右侧抽屉拖拽上传本地 `.zip` 技能包或 `SKILL.md`、预览自动解析出的元数据与脚本提示、勾选挂载的 **Agent Definition** 并按需配置折叠的高级 **Permission** 门槛，同时提供独立的治理配置抽屉与程序化接口接缝。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 扩展 `agent_skills` 元数据列（`version`、`license`、`compatibility`、`sourceKind`、`sourceRef`、`bundleSha256`、`hasScripts`、`fileCount`、`createdAt`）并新增级联子表 `agent_skill_files`（存储规范化相对路径、文件分类 `skill`/`reference`/`asset`/`script`/`other`、体积、文本标识、哈希与原始二进制内容）；迁移脚本显式清空旧 `agent_skills` 记录
- [ ] 实现基于 `fflate` 与 `@tanstack/ai-skills` 的标准化技能包解析与安全校验模块：同时支持 `.zip` 归档与单个 `SKILL.md`，严格拦截绝对路径、目录穿越、符号链接、超限体积/解压总字节/文件数、非法 Frontmatter 及覆盖保留标识 `dept-audit-export`，完整保留 `scripts/` 并标记 `hasScripts`
- [ ] 交付后端 OpenAPI 接口：目录列表（含权限范围内可见的内置只读技能 `isBuiltin: true`）、本地文件上传导入（`multipart/form-data`，默认停用，冲突时支持显式覆盖并保留既有治理配置）、治理更新（仅更新 `status`、`agentIds`、`requiredPermissions`，拒绝修改内置技能）、删除（拒绝删除内置技能并级联清理文件），并保留程序化标准写入接口作为未来智能体创建技能的接缝
- [ ] 强制全部管理接口校验 `agent:skill:*` **Permission**、校验所选 `agentIds` 为已注册 **Agent Definition**、校验 `requiredPermissions` 不越出操作者 **Authorization Snapshot**、阻断 **Impersonation** 并向 **Audit Log** 写入不含完整正文的结构化差异
- [ ] 重构 `/agent/skills` 为与智能体定义视觉统一的卡片网格（状态筛选标签页、关键词搜索、字母徽章、版本/来源/含脚本标签、关联智能体展示、快捷启停开关、内置只读展示与末尾虚线新增卡片），彻底移除旧手工 Markdown 编写弹窗
- [ ] 交付两步新增抽屉（Step 1 本地 `.zip` / `SKILL.md` 拖拽上传 → Step 2 解析预览卡片、文件数与脚本提示、**Agent Definition** 多选、启用开关与默认折叠的 `PermissionSelector`；中途关闭保留为目录内停用项）以及已安装技能的治理配置抽屉
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过归档解析单测、API 集成测试（涵盖上传导入、保留脚本、内置只读、权限反越权、**Impersonation** 与脱敏审计）及 Admin 组件测试验证
