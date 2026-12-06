# 03: 非阻塞 Redis 缓存监控大盘（受控命名空间 SCAN 巡检、脱敏预览与 UNLINK 清理）

**What to build:** 交付端到端的「缓存监控」运维面板：受权管理员可查看 Redis 核心运行态指标（内存、键数、命中率、运行时长与版本），在严格禁止 `KEYS *` 的前提下基于非阻塞游标 `SCAN` 按受控业务命名空间分页巡检缓存键、查看单键 TTL 与安全脱敏后的值预览，并支持基于非阻塞 `UNLINK` 按单键或按命名空间安全清理，在 `apps/admin` 的 `/monitor/cache` 页面完整交付。

**Blocked by:** 01: 监控权限目录、多副本 SSE 实时推送总线与前端全局联动（强退弹窗 + 公告红点）

**Status:** resolved

- [x] 在 `apps/api` 新增 `monitor/cache` OpenAPI 模块并定义受控业务命名空间白名单（覆盖真实前缀：`ba:` 认证会话、`authz:user:` 权限快照、`dict:type:` 数据字典、`config:key:` 系统参数、`rl:` 接口限流、`idemp:` 幂等防重），任何越出白名单的键读取或删除请求必须直接拒绝
- [x] 提供 `GET /api/monitor/cache/overview`（`monitor:cache:list`）解析 Redis `INFO` 与 `DBSIZE`，返回结构化运行指标（已用内存、峰值内存、总键数、命中/未命中次数与命中率、运行秒数、客户端连接数、Redis 版本）及受控命名空间清单
- [x] 提供非阻塞键巡检接口 `GET /api/monitor/cache/keys` 与单键详情接口 `GET /api/monitor/cache/value`（均需 `monitor:cache:list`）：键列表严格采用 `SCAN` 游标分页（带受控 `COUNT` 上限，绝不使用 `KEYS *`）返回键名、类型与 TTL；单键预览对敏感命名空间（`ba:` 会话/令牌、`idemp:` 请求响应、`config:key:` 敏感参数键）强制脱敏遮蔽（复用 `redactSensitiveData` 并禁止输出原始 Session Token），同时对超长值执行安全截断
- [x] 提供单键清理 `DELETE /api/monitor/cache/key` 与按命名空间批量清理 `DELETE /api/monitor/cache/namespace/{namespace}`（均声明 `monitor:cache:delete`、`rateTier: "sensitive"` 及 **Audit Log** 审计），底层严格使用 `UNLINK` 与既有 `deleteRedisKeysByPrefix`（`SCAN` + 分批 `UNLINK`）非阻塞执行
- [x] 同步 OpenAPI 类型客户端并在 `apps/admin` 注册 `/monitor/cache` 路由与「系统监控 -> 缓存监控」侧边栏菜单，构建缓存监控页面：顶部 Redis 指标卡、左侧命名空间切换栏、右侧游标分页键列表（含 TTL 与类型徽章）、侧滑抽屉脱敏值预览，以及经 `useApiAction` + `ConfirmDialog` 二次确认的单键与命名空间清理操作（清理认证命名空间时给出明确风险提示）
- [x] 编写后端集成测试（Testcontainers PG 17 + Redis 7）：写入多批跨命名空间测试键，验证 `INFO` 指标解析、多页游标 `SCAN` 遍历、敏感会话/参数/幂等键预览已彻底脱敏、越界前缀/键被拒绝、`UNLINK` 单键与命名空间清理生效且写入 **Audit Log**，以及无权限 **User** 返回 `403`

**Resolution note:** 已落地 `apps/api/src/modules/monitor/cache/{schema,service,route}.ts`（含 `ba:` 加密句柄防明文 Session Token 泄露、完整 `SCAN` 批次防跳键与敏感值递归脱敏）、OpenAPI 类型同步、`/monitor/cache` 页面与菜单，以及 `monitor-cache.integration.test.ts`；format/lint/typecheck 与集成测试全绿。
