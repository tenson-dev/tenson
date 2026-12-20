# 03: Agent Skill 只读文件树浏览器、标准化导出与三层运行时资源接入

**What to build:** 完整释放 **Agent Skill** 技能包的多文件价值并补齐审计与迁移闭环：运行时接入 `@tanstack/ai-skills` 的三层渐进式披露，使授权 **User** 在对话激活技能后能够按需只读读取 `references/` 与 `assets/` 参考资料，同时以只读清单宣告 `scripts/`（标记 `no-runtime`，严禁宿主机执行）；管理员可在技能卡片上打开只读文件树预览抽屉逐一审阅内置与目录技能的全部文件内容，并一键将任意技能导出为符合 Agent Skills 标准的 `.zip` 技能包。

**Blocked by:** 01 (Agent Skill 完整技能包底座、本地上传导入与卡片控制台)

**Status:** ready-for-agent

- [ ] 升级 `@tenson/agent` 数据库技能源完整实现 `@tanstack/ai-skills` 的 `SkillSource` 契约：`list()` 返回含 `name`、`description`、`license`、`compatibility` 的目录；`load()` 复核权限与状态并返回完整 `SKILL.md`；`listResources()` / `readResource()` 按路径只读读取 `reference` 与 `asset` 文件并执行安全路径校验；`listScripts()` / `readScript()` 返回 `script` 文件清单且固定标记 `executable: false, reason: "no-runtime"`
- [ ] 交付后端文件树与导出接口：`GET /api/agents/skills/{slug}/files`、`GET /api/agents/skills/{slug}/files/content`（严格路径校验，二进制文件返回元信息而不输出乱码）与 `GET /api/agents/skills/{slug}/export`（打包标准 `.zip` 并以 `content-disposition` 下发下载头），同时覆盖数据库技能与内置只读技能 `dept-audit-export`，受 `agent:skill:list` **Permission** 与 **Impersonation** 守卫保护
- [ ] 在 Admin `/agent/skills` 交付只读文件树预览抽屉（按 `SKILL.md`、`references/`、`scripts/`、`assets/` 分组展示文件树与单文件预览区，对二进制文件提示体积不可预览，对 `scripts/` 明确标注当前仅归档保留待沙箱执行，顶部提供一键导出 `.zip` 按钮）并在卡片操作中接入文件浏览与导出入口
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过 API 与运行时集成测试（验证对话中通过 `read_resource` 读取参考文件、`listScripts` 返回 `no-runtime` 不执行、权限隔离与 `.zip` 导出再导入往返一致）及 Admin 组件测试验证
