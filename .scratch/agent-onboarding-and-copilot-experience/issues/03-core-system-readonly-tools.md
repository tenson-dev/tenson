# 03: 核心系统只读查询内置工具集

**What to build:** 为 Copilot 补齐面向平台核心只读运维与治理场景的一组内置查询工具，使拥有对应 **Permission** 的 **User** 可以直接通过自然语言查询自己 **Data Scope** 内的 **Department** 组织树与成员统计、查询指定 **Role** 的权限清单并对比两个 **Role** 的权限差异、按时间窗/操作者/模块/状态检索脱敏后的 **Audit Log** 与 **Login Log** 摘要、以及查看当前允许读取的 **System Setting** 配置值。所有工具严格遵循按需延迟加载、服务端实时权限裁决、**Data Scope** 行级隔离、**Impersonation** 拦截与统一审计追踪，未获授权的 **User** 完全看不到对应工具且无法调用。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 新增 **Department** 组织树摘要与部门成员统计只读工具，强制按当前 **User** 的 **Data Scope** 过滤可见部门与计数，跨范围部门查询不泄露存在性或成员数
- [ ] 新增 **Role** 列表/权限明细查询及双 **Role** 权限差异对比只读工具，仅对具备角色查看 **Permission** 的 **User** 可见与可执行
- [ ] 新增 **Audit Log** 与 **Login Log** 摘要检索只读工具，支持按时间范围（遵循请求 **Time Zone**）、操作者、模块、动作与成败状态筛选，返回结果严格限量分页且排除原始敏感请求体与机密字段
- [ ] 新增 **System Setting** 只读查询工具，仅返回当前 **User** 有权查看的配置项及脱敏后的有效值，严禁返回密钥类或未授权系统配置
- [ ] 所有新增只读工具正确配置 `riskLevel: "read"`、权限绑定、`lazy: true` 及适当只读缓存策略，并确保 **Impersonation** **Session** 保持既有阻断行为
- [ ] 对无对应 **Permission** 的 **User**，工具目录中不暴露相应工具且模型无法通过任何提示词触发；集成测试覆盖每个工具的授权成功、无权限拦截、**Data Scope** 隔离与脱敏输出
- [ ] 补齐相关结果展示、工具提示与错误文案的 `zh-CN` / `en-US` / `ja-JP` 三语词条，并通过受影响模块的 API 集成测试与 Admin 渲染测试
