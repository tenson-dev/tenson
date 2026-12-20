# 08: Agent Skill 脚本沙箱执行桥接

**What to build:** 打通包含 `scripts/` 的脚本型 **Agent Skill** 在隔离沙箱中的真实执行闭环。当平台沙箱已启用且满足双重权限门禁（目标 **Agent Definition** 开启代码模式且当前 **User** 同时具备沙箱执行 **Permission** 与该技能的全部 `requiredPermissions`、且非 **Impersonation**）时，运行时直接将阶段一完整归档在 `agent_skill_files` 中的技能文件树只读挂载至 `SandboxRunner` 工作目录，并将 `@tanstack/ai-skills` 的 `listScripts` 升级为受控可执行；脚本产出文件同样走受管 **File** 扫描回传管线并记入 **Agent Run** 与 **Audit Log**，既有已导入的技能包无需重新上传即可零改造生效。

**Blocked by:** 03 (Agent Skill 只读文件树浏览器、标准化导出与三层运行时资源接入), 07 (隔离代码沙箱运行时（`SandboxRunner`）、后台配置与受管文件产物闭环)

**Status:** ready-for-agent

- [ ] 扩展 `@tenson/agent` 技能运行时与 `SandboxRunner` 桥接：当沙箱可用且满足双重门禁及技能 `requiredPermissions` 时，将 `listScripts` 返回项切换为可执行状态并暴露受控脚本执行能力；沙箱关闭或当前 **User** / **Agent Definition** 未获授权时继续降级为 `executable: false` 且严禁执行脚本
- [ ] 执行技能脚本前将 `agent_skill_files` 完整文件树以只读方式挂载至沙箱工作目录（连同当前 **User** 授权的本会话附件），强制校验入口脚本路径必须属于当前已激活技能包内的 `script` 文件（拒绝路径穿越与任意未声明路径），复用 `SandboxRunner` 资源配额与默认断网硬约束
- [ ] 脚本执行产出文件复用受管 **File** 校验、扫描与会话归属回流管线，并在对话卡片、`/agent/runs` 运行详情与 **Audit Log** 中记录技能标识、脚本路径、耗时、退出码与脱敏资源摘要
- [ ] 更新 Admin 技能卡片与只读文件树预览抽屉中的脚本状态提示：根据当前平台沙箱启用状态动态区分展示“沙箱就绪可执行”与“待启用沙箱后可执行”
- [ ] 补齐 `zh-CN` / `en-US` / `ja-JP` 三语词条，并通过基于 Fake `SandboxRunner` 的 API 与运行时集成测试（覆盖已归档技能包零重传挂载执行、权限与 **Impersonation** 拦截、路径越界拒绝、产物进入受管 **File** 管线与沙箱关闭自动降级）及 Admin 组件测试验证
