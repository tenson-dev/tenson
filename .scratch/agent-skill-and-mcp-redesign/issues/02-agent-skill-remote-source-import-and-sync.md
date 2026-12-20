# 02: Agent Skill 多生态远程源拉取与手动同步更新

**What to build:** 为 **Agent Skill** 打通主流开源生态的远程一键导入与受控升级能力。管理员在新增技能抽屉 Step 1 的单一智能源地址输入框中粘贴公开技能标识或链接（支持 ClawHub、SkillHub.cn、`skills.sh`、GitHub、GitLab 仓库或子目录链接以及 `.zip` / `SKILL.md` 直链），后端经匿名 DNS-pinning SSRF 防护与多跳 handoff 解析自动下载并规范化为完整技能包进入 Step 2 装配；对于已安装的远程来源技能，管理员可在治理抽屉或卡片操作中手动触发“从来源同步更新”，原地刷新技能包内容并保留原有 **Agent Definition** 挂载、启停状态与 **Permission** 门槛。

**Blocked by:** 01 (Agent Skill 完整技能包底座、本地上传导入与卡片控制台)

**Status:** ready-for-agent

- [ ] 实现多生态技能源地址解析器：无歧义识别 ClawHub（裸 slug、带版本号、`@owner/slug`、`clawhub.ai` / `clawhub.com` URL）、SkillHub.cn、`skills.sh`（经 ClawHub 联合解析获取固定 commit 与子目录，404 时提示改用 GitHub 目录链接）、GitHub（仓库 / `tree` / `blob` / `archive` / `releases` / `codeload`）、GitLab（群组项目 / `/-/tree` / `/-/blob` / `/-/archive`）及 `.zip` / `.md` 直链，明确拒绝裸 `owner/repo` 等歧义输入与非 HTTP(S) 协议
- [ ] 实现安全远程拉取器：强制匿名请求、复用平台既有 DNS-pinning SSRF 防护与 `allowedHosts` 配置、限制最多 3 跳 JSON handoff（每跳重新解析并校验 SSRF）、透传 `AbortSignal` 与超时及下载体积上限，并暴露单一高层 `fetch` 接缝供集成测试对接本地模拟源服务器
- [ ] 交付 `POST /api/agents/skills/import-source`（记录 `sourceKind` 与 `sourceRef`，默认停用，支持显式 `overwrite`）与 `POST /api/agents/skills/{slug}/sync`（仅允许存在 `sourceRef` 的非内置技能手动同步，原子替换文件树与元数据并保留原 `status`、`agentIds`、`requiredPermissions`，同步写入脱敏 **Audit Log**）
- [ ] 在新增抽屉 Step 1 接入智能源地址输入框（与本地上传互斥，配清晰的生态示例与本地化错误提示），在已安装远程技能的治理抽屉与卡片菜单中接入“从来源同步更新”操作与结果反馈
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，同步 OpenAPI 生成客户端，并通过源解析器纯逻辑单测、基于本地模拟 HTTP 服务器的 API 集成测试（覆盖各生态路径、handoff、SSRF 与重定向阻断、同步更新保留治理配置）及 Admin 组件测试验证
