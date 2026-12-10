# 04: 同步修订 ADR-0003、架构规范与 `apps/web` 文档站及拓扑图

**What to build:** 确保项目架构决策记录、仓内 Agent 规范与对外 Fumadocs 文档站完全反映收口后的单一 Hono OpenAPI 认证边界与精简后的工作区拓扑，消除文档与代码的漂移。

**Blocked by:** 03: 移除 `/api/auth/*` 通配挂载、收口 `packages/auth` 至 `apps/api` 并精简容器构建

**Status:** ready-for-agent

- [ ] 修订 ADR-0003，显式记录将 Better Auth 收归 `apps/api` 内部纯服务端引擎、撤销 `@workspace/auth` 双出口拆包与 `/api/auth/*` 通配挂载的演进原因与后果，同时明确保留 AuthN/AuthZ 双平面分离与 Redis 零窗口 **Session** 吊销的核心结论
- [ ] 同步更新仓库架构边界规范与 `apps/admin`、`apps/api` 协作规范中的单向依赖图与认证入口说明，移除 `@workspace/auth` 与前端直连 Better Auth 客户端的旧约束
- [ ] 更新 `apps/web` 文档站的核心架构导读、认证与会话指南、部署指南（反映精简后的容器镜像裁剪列表）以及首页交互架构拓扑图组件，移除 `@workspace/auth` 节点并准确描述统一 OpenAPI 认证网关
- [ ] 验证 `apps/web` 站点测试与静态生产构建（`pnpm --filter web build`）零警告零错误通过，全仓 `pnpm check` 通过
