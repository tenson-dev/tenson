# 04: Super Admin 专属 `@bull-board/hono` 队列看板与安全隔离

**What to build:** 为 **Super Admin** 交付底层 BullMQ 队列运维看板：在 `apps/api` 受保护同源路径 `/api/monitor/queues` 挂载 `@bull-board/hono` 并对接共享队列注册表（支持查看积压、延迟、活跃、失败死信与重试状态，并为 Spec 08 **Export Job** 队列即插即用做好准备），强制实施未登录 `401`、非 **Super Admin** 严格 `403` 的双重隔离与路径级 CSP 安全头；在 `apps/admin` 仅为 **Super Admin** 暴露队列看板入口，并同步 `apps/web` 相关模块文档。

**Blocked by:** 01: 定时任务数据模型、白名单处理器注册表、BullMQ 调度同步与任务管理页

**Status:** ready-for-agent

- [ ] 在 `apps/api` 引入 `@bull-board/api` 与 `@bull-board/hono`（结合 Node 静态资源适配），将队列看板挂载至 `/api/monitor/queues`（直接复用现有 Vite 开发代理与生产 Caddy `/api/*` 同源反代规则），通过共享队列注册表接入 **Scheduled Job** 队列并支持后续 Spec 08 队列零改造挂载
- [ ] 对 `/api/monitor/queues` 及其全部子路径（页面、静态资源与内部操作 API）强制挂载会话认证中间件与 **Super Admin** 专属守卫：未登录或失效 **Session** 返回 `401`，已认证但非 **Super Admin** 的 **User**（即使已获授全部 `monitor:job:*` **Permission**）统一返回 `403`
- [ ] 为 `/api/monitor/queues` 前缀配置独立且最小化的路径级 CSP 响应头（参照 `/reference` 策略），确保看板 SPA 与静态脚本/样式正常加载，同时严格保持其余 `/api/*` 路由的默认严苛安全响应头不变
- [ ] 在 `apps/admin` 仅为 **Super Admin** 暴露「队列看板」入口（如 `/monitor/jobs` 顶部工具栏外链按钮，安全新标签打开 `/api/monitor/queues`）；普通 **User** 与非 **Super Admin** 管理员界面完全隐藏该入口
- [ ] 同步更新 `apps/web/content/docs/` 中关于异步作业调度、白名单处理器、任务日志与 **Super Admin** 队列看板的架构与使用文档，并验证 `pnpm --filter web build` 通过
- [ ] 编写后端集成测试（Testcontainers PG 17 + Redis 7）覆盖 `/api/monitor/queues` 及其内部队列 API 对未登录返回 `401`、对持有任务管理 **Permission** 的普通 **User** 返回 `403`、对 **Super Admin** 返回 `200` 且正常返回队列信息，以及路径级 CSP 不影响常规 `/api/*` 默认安全头；补充前端入口的 **Super Admin** 可见性单元测试，确保 `pnpm check` 与受影响工作区测试全绿
