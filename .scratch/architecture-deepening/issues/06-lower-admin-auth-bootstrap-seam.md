# 06: 将 Admin Auth Bootstrap 接缝下沉至 HTTP / SSR 适配器

**What to build:** 移除后台认证引导模块中生产未调用的组合方法与高层浅层传输壳，将适配器接缝下沉至低层 HTTP `fetch` 与 SSR 请求/响应头读写能力，使现有认证引导接口直接成为测试表面并全面覆盖 SSR 续期 `Set-Cookie` 转发、HTTP 状态分级与畸形载荷 fail-closed 逻辑。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 删除后台认证引导模块中零生产调用的 `loadSessionAndAuthz` 方法与高层浅层传输接口，收敛为以低层 HTTP/SSR 适配器驱动的深模块
- [ ] 将 SSR 请求头转发（含 Cookie、地区偏好与客户端上下文头）、**Session** 每日自动续期 `Set-Cookie` 响应头合并透传、`/api/me` 与 `/api/authz/me` 的 `401/403` vs `5xx` vs 网络失败 vs 畸形载荷 fail-closed 判别以及 `/api/auth-config` 降级默认值全部收口在适配器接缝之上
- [ ] 服务端请求/响应头读取与写入钩子继续严格隔离在服务端分支，确保客户端打包产物零服务端模块泄漏（既有架构边界守卫测试保持全绿）
- [ ] 用基于低层内存 HTTP/SSR 适配器的测试替换原高层假传输体单测，直接验证上述 SSR `Set-Cookie` 转发、头透传、状态码分级与畸形载荷拒绝路径；全仓 `pnpm check` 与 `apps/admin` 测试全部通过
