# 01: 监控权限目录、多副本 SSE 实时推送总线与前端全局联动（强退弹窗 + 公告红点）

**What to build:** 打通支持多副本水平扩展的服务端单向实时推送全链路：在共享包定义系统监控 **Permission** 目录与标准 SSE 事件契约（`session.revoked`、`notice.published`、`export.completed`）；在 `apps/api` 基于 Hono 原生 `streamSSE` 与独立 ioredis Pub/Sub 订阅连接构建事件中心及鉴权流端点 `/api/events/stream`，并与现有发布 **Notice**、停用/删除 **User** 动作即时联动；在 `apps/admin` 挂载单一全局 SSE 订阅器，实时驱动「顶栏公告未读红点」与「被强退/停用即时弹窗跳转登录」，并验证 Vite 开发代理与生产 Caddy 透传无缓冲。

**Blocked by:** Spec 04 (resolved), Spec 05 (resolved)

**Status:** resolved

- [x] 在 `@workspace/shared` 扩展系统监控 **Permission** 目录（`monitor` 目录与 `monitor:online:list`、`monitor:online:revoke`、`monitor:cache:list`、`monitor:cache:delete`、`monitor:server:view`）并确保幂等种子可同步写入，同时定义强类型的 SSE 事件契约（含 `session.revoked`、`notice.published` 与为 Spec 08 预留的 `export.completed`）与解析校验函数及单元测试
- [x] 在 `apps/api` 实现基于独立 ioredis Pub/Sub 订阅客户端的实时事件总线与活跃连接注册表（为 Spec 09 优雅停机预留 `closeAll()` 句柄），按当前 `userId`、`sessionId` 与全局广播频道路由消息；暴露受 `runtime.protect()` 鉴权与限流保护的 `GET /api/events/stream`（Hono `streamSSE`，发送标准 SSE 帧与定时心跳注释帧，输出 `Cache-Control: no-cache` 与 `X-Accel-Buffering: no`，并在连接断开或客户端 abort 时严格解绑监听器释放资源）
- [x] 将现有业务变更接入事件发布：发布 **Notice** 时跨实例广播 `notice.published`；停用（ban）或删除 **User** 时向目标 `userId` 发布 `session.revoked`（带原因说明），保证在多副本场景下由副本 A 发布的事件可即时送达连在副本 B 的浏览器
- [x] 在 `apps/admin` 受保护布局挂载单一全局 SSE 订阅管理（支持断线自动重连、登录态变化清理与重复弹窗去重）：收到 `session.revoked` 时立即弹出醒目的下线提示框、清空客户端查询缓存并引导返回 `/login`；收到 `notice.published` 时立即刷新 `/api/notices/inbox` 缓存并实时更新顶栏通知图标未读红点与未读数（可直达查看公告）；收到 `export.completed` 时弹出带下载入口的 Toast 提示
- [x] 核验并补充本地 Vite `/api` 代理与生产 Caddy `flush_interval -1` 的 SSE 实时透传配置与测试；编写后端集成测试（Testcontainers PG 17 + Redis 7）覆盖未认证连接返回 `401`、通过独立 Redis 发布端跨实例投递 `session.revoked` 与 `notice.published` 实时帧、连接 abort 后零残留监听器，以及前端 SSE 事件分发单元测试

**Resolution note:** 已落地系统监控 6 项 Permission 目录、`@workspace/shared` SSE 强类型契约与单测、多副本 Redis Pub/Sub `createRealtimeEventHub` 与 `/api/events/stream`、公告发布/用户停用删除联动推送、Admin 全局 SSE 订阅/强退弹窗/顶栏未读铃铛与 Vite/Caddy 透传核验；全量单元与 Testcontainers 集成测试全绿。
