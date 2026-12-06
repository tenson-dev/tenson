# 04: 服务监控大盘（systeminformation 节流采集与 ECharts 响应式仪表盘）

**What to build:** 交付端到端的「服务监控」运行态观测大盘：后端基于 `systeminformation` 与 Node.js 进程运行态指标采集宿主机 CPU、内存、磁盘文件系统及进程堆内存/运行时长，配短周期内存缓存节流与并发请求合并（single-flight），严格限制为持有 `monitor:server:view` **Permission** 的运维管理员或 **Super Admin** 只读访问；前端引入 ECharts 封装客户端安全、响应式自适应的仪表盘与资源使用率图表，落地 `/monitor/server` 页面并支持手动刷新与可控间隔自动刷新。

**Blocked by:** 01: 监控权限目录、多副本 SSE 实时推送总线与前端全局联动（强退弹窗 + 公告红点）

**Status:** resolved

- [x] 在 `apps/api` 引入 `systeminformation` 并新增 `monitor/server` OpenAPI 模块，提供只读接口 `GET /api/monitor/server`（`runtime.protect({ permission: PERMISSIONS.MONITOR_SERVER_VIEW })`），返回符合严格 OpenAPI Schema 的宿主机 CPU（型号、核心数、实时负载/使用率）、宿主机内存（总量/已用/可用/使用率）、磁盘分区挂载占用列表、操作系统/主机信息以及 Node.js 进程遥测（版本、PID、运行时长、RSS/HeapUsed/HeapTotal/External 内存）
- [x] 为服务监控采集实现短周期内存节流（默认 3–5 秒缓存窗口）与并发去重（single-flight），防止多管理员或高频自动刷新同时触发大量底层系统调用拖垮 API 节点，并支持清晰返回采样时间戳 `collectedAt` 与缓存命中状态
- [x] 同步 OpenAPI 类型客户端，在 `apps/admin` 引入 `echarts` 并封装可复用的轻量 React 图表容器组件（仅客户端初始化以避免 TanStack Start SSR 报错、基于 `ResizeObserver` 响应窗口与侧边栏缩放、卸载时严格调用 `dispose()` 释放实例、自适应浅色/深色主题）
- [x] 在 `apps/admin` 注册 `/monitor/server` 路由与「系统监控 -> 服务监控」菜单，构建服务监控大盘：CPU 与内存使用率 ECharts 仪表盘、Node.js 堆内存分布图表、宿主机/运行时元信息卡片、磁盘挂载占用明细表，以及顶部手动刷新按钮与可控间隔自动刷新选择器（`关闭` / `5s` / `10s` / `30s`）
- [x] 编写后端集成测试（验证 OpenAPI 返回结构完整合规、短周期节流缓存与并发去重生效、无 `monitor:server:view` 权限的 **User** 返回 `403`）与前端单元测试（验证图表组件卸载清理与自动刷新间隔控制行为），确保全仓 `pnpm check && pnpm test && pnpm build && pnpm openapi:check` 全绿

**Resolution note:** 已引入 `systeminformation` 与按需模块化 `echarts`，落地 `apps/api/src/modules/monitor/server/{schema,service,route}.ts`（含 4s 短周期内存节流与 single-flight 去重）、SSR 安全的 `EChartsPanel` 与 `/monitor/server` 仪表盘页面、`monitor-server.integration.test.ts` 及 `echarts-panel.test.tsx`，单测与集成测试全绿。
