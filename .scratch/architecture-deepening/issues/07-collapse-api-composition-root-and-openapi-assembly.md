# 07: 收敛 API 组合根并解耦静态 OpenAPI 装配

**What to build:** 将静态 OpenAPI 3.1 路由契约描述与运行期业务处理函数绑定分离，使静态 OpenAPI 导出彻底告别空壳运行时强转和运行期构造器误执行，同时裁剪应用组合根中零调用方的假设性覆盖项与丢弃关闭句柄的浅层封装。

**Blocked by:** 01: 收口 Session 生命周期与治理集群, 02: 将 User 与 Role 反越权治理收口至授权模块, 03: 统一提交后 Audit Log 与 Authorization Snapshot 编排

**Status:** ready-for-agent

- [ ] 将 `apps/api` 所有 OpenAPI 路由的静态契约描述与运行期处理函数绑定解耦，使静态 OpenAPI 文档导出仅装配声明式路由描述与占位处理器，彻底移除全部 `undefined as unknown as T` 强转，且导出过程不实例化任何缓存、加密或业务运行期模块
- [ ] 裁剪应用与后台组合根中 6 个零调用方覆盖项（`exportRegistry`、`fileStorage`、`configReader`、`jobsModule`、`exportsModule`、`isDraining`），仅保留生产宿主与集成测试真实注入的适配器，消除重复的默认实例手工预构造
- [ ] 删除丢弃 `close()` 生命周期句柄的浅层 `createApp` 封装，确保所有集成测试与宿主入口显式释放运行期资源
- [ ] 移除为测试关闭顺序而在组合根上开洞的强制类型伪造测试，以真实运行时集成测试或私有顺序测试守卫优雅停机释放顺序
- [ ] `pnpm openapi:sync` 与 `pnpm openapi:check` 零漂移（导出 OpenAPI 文档与 `@workspace/api-client` 契约无意外变更），全仓 `pnpm check` 与 `apps/api` 测试全部通过
