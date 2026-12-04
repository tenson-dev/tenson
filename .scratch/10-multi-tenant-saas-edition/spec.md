# Spec 10: 多租户 SaaS 版本演进

**Status:** ready-for-agent
**Depends on:** 09-observability-scaffolding-and-delivery
**Related ADRs:** ADR-0003, ADR-0004, ADR-0006

## Problem Statement

在单租户企业内部版（Specs 01–09）全量功能稳定交付后，当产品需要以 SaaS 形态同时服务多家独立客户组织（**Tenant**）时，必须确保每个 **Tenant** 拥有完全独立的 **Department** 树、自定义 **Role** 体系、**Dictionary** / **System Config** / **Notice** 与业务数据，并且即便某个业务查询意外遗漏应用层租户过滤条件，数据库底层也能强制阻断跨 **Tenant** 数据泄露。

## Solution

按照 ADR-0006 预留的演进路径，基于单租户完整底座推出多租户 SaaS 版本：启用 Better Auth `organization()` 插件托管 **Tenant** 生命周期、成员邀请与 `session.activeOrganizationId` 切换；通过平滑数据库迁移为全部领域表补充 `organization_id` 并重构租户内唯一约束；在 PostgreSQL 启用原生 Row-Level Security（RLS）作为租户隔离底线（配合事务级 `SET LOCAL` 兼容连接池）；将 Redis **Authorization Snapshot**、字典/参数缓存、对象存储路径与 SSE 频道全面按 `organization_id` 命名空间隔离；并在 `apps/admin` 提供顶栏 **Tenant** 切换器与平台级 **Tenant** 管理能力。

## User Stories

1. 作为平台 **Super Admin**，我希望在平台管理端创建、编辑、启停和初始化新的 **Tenant**（自动为新租户初始化默认根 **Department**、租户管理员 **Role** 与初始基础 **Dictionary**），以便快速开通新客户组织。
2. 作为租户管理员，我希望邀请已有或新建 **User** 加入我的 **Tenant**，并仅在当前 **Tenant** 内为其分配归属 **Department** 与 **Role**，以便独立管理本组织人员。
3. 作为跨多个 **Tenant** 的 **User**，我希望在 `apps/admin` 顶栏一键切换当前激活的 **Tenant**（更新 `session.activeOrganizationId`），切换后前端权限快照、侧边栏菜单、所有业务列表缓存与 SSE 订阅频道自动失效并按新 **Tenant** 上下文重新加载，以便无串租户风险地多组织协作。
4. 作为租户管理员，我希望在自己 **Tenant** 内自定义 **Department** 树、**Role**（含五级 **Data Scope**）、**Dictionary**、**System Config** 与 **Notice**，且相同角色编码或字典编码在不同 **Tenant** 间互不冲突，以便各客户组织完全自治。
5. 作为安全架构师，我希望 PostgreSQL 原生 RLS 强制校验所有租户隔离表的 `organization_id = current_setting('app.current_organization_id')`，以便即便某段代码漏写应用层过滤甚至执行手写 SQL，数据库底层也绝不返回或修改其他 **Tenant** 的一行数据。
6. 作为安全架构师，我希望 **Tenant** 管理员即使拥有本租户内的全部权限（如 `ALL` **Data Scope**），也只能看到和操作本 **Tenant** 内的数据与在线会话，绝无法越权查看其他 **Tenant** 的数据、缓存键、定时任务日志或导出文件，以便满足 SaaS 多租户强隔离合规要求。
7. 作为运维人员，我希望 **Export Job**、**Scheduled Job** 与 S3 对象存储路径均绑定 `organization_id` 上下文，后台 Worker 在执行任何租户作业前均显式建立对应租户事务上下文并校验租户状态，以便异步队列同样具备严格的租户隔离。
8. 作为平台运营人员，我希望停用某个 **Tenant** 后，该租户下所有活跃操作立即被拦截拒绝，且其挂靠的租户级 **Scheduled Job** 同步暂停，以便到期欠费或风控冻结立即生效。

## Implementation Decisions

- **Better Auth `organization()` 插件接入（`@workspace/auth`）**：
  - 启用 Better Auth `organization()` 插件，由其托管 `organization`（映射领域概念 **Tenant**）、`member`、`invitation` 表与 `session.activeOrganizationId` 切换能力；扩展 `organization` 业务字段（如租户状态、套餐/配额元数据，配置 `input: false`）。
  - 区分“平台级 **Super Admin**”与“租户内管理员”两层身份：平台级 **Super Admin** 管理 **Tenant** 生命周期并可进入平台治理视图；租户内所有业务请求必须持有有效的 `activeOrganizationId` 且目标 **Tenant** 处于启用状态。
- **数据模型多租户迁移与 PostgreSQL RLS（`@workspace/db`，遵守 ADR-0004、ADR-0006）**：
  - 为 `sys_departments`、`sys_roles`、`sys_user_roles`、`sys_dict_types`、`sys_configs`、`sys_notices`、`sys_audit_logs`、`sys_files`、`sys_export_jobs`、`sys_jobs` 及所有业务表新增 `organization_id TEXT NOT NULL REFERENCES organization(id)`。
  - 将原单租户全局唯一约束重构为租户内复合唯一约束（如角色 `(organization_id, code)`、字典 `(organization_id, code)`、参数 `(organization_id, config_key)`）；用户所属部门关联迁移至“成员-租户-部门”关系（支持同一 **User** 在不同 **Tenant** 归属各自独立的 **Department**）。
  - 在所有租户隔离表启用 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` 与 `FORCE ROW LEVEL SECURITY`（应用运行使用非 superuser/非 `BYPASSRLS` 数据库角色），统一通过事务级 DB 上下文辅助器在事务内执行 `SET LOCAL app.current_organization_id = <orgId>`，确保完美兼容 PgBouncer Transaction Pooling 且零连接污染。
  - 保持 **Data Scope** 仍由 Drizzle `buildDataScopeFilter` 在租户边界内叠加执行（RLS 守住租户隔离底线 + Drizzle 过滤器处理租户内五级部门/多角色并集，两者各司其职）。
- **缓存、SSE、存储与异步任务全链路租户隔离（`apps/api`）**：
  - Redis 键全面按租户命名空间重写：权限快照改为 `authz:org:{orgId}:user:{userId}`，字典与参数缓存改为 `dict:org:{orgId}:type:{code}`、`config:org:{orgId}:key:{key}`。
  - SSE 订阅频道按 `org:{orgId}` 隔离全局公告广播，避免租户 A 发布 **Notice** 推送给租户 B。
  - 对象存储对象键强制前缀 `tenants/{orgId}/...`，并在签发预签名与 Worker 执行导出/清理时双重校验 `organization_id`。
  - BullMQ Job Payload 携带 `organizationId`，Worker 执行前校验租户启用状态并在对应 RLS 事务上下文中执行查询与写入。
- **前端多租户交互（`apps/admin`）**：
  - 将授权态 TanStack Query Key 升级为 `['authz', session.user.id, session.session.activeOrganizationId]`；在顶栏提供 **Tenant** 切换组件，切换后刷新活跃组织并重置全部租户域 Query 缓存与 SSE 连接。
  - 新增平台级“租户管理”模块（仅平台 **Super Admin** 可见），支持新建/启停租户与一键初始化租户默认组织和角色模板。

## Testing Decisions

- **测试原则**：以真实 PostgreSQL 17（强制使用非 `BYPASSRLS` 业务角色连接）与 Redis 7 容器作为测试接缝，从安全对抗视角验证即使故意绕过应用层条件也无法跨租户读写。
- **测试接缝与覆盖模块**：
  - 后端真实库多租户隔离测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7）：
    - **RLS 底线验证**：在租户 A 的事务上下文中直接执行不带 `WHERE organization_id` 的查询与更新，断言 PostgreSQL RLS 严格仅返回/影响租户 A 数据，零泄露租户 B 记录；未设置 `app.current_organization_id` 时默认 Fail-Closed 返回 0 行。
    - **跨租户越权对抗**：租户 A 管理员（含 `ALL` Data Scope）持租户 B 的用户 ID、部门 ID、角色 ID、文件 ID 或导出任务 ID 发起读写/下载/强退请求，全部返回 `403`/`404`。
    - **同编码共存与切换**：租户 A 与租户 B 各自创建相同 `code` 的角色与字典互不冲突；同一 **User** 切换 `activeOrganizationId` 后权限快照、部门树与数据列表完整切换且无缓存串台。
    - **SSE 与异步队列隔离**：租户 A 发布 **Notice** 时租户 B 的活跃 SSE 连接不收到事件；停用租户后其成员下次 API 请求立即被拒绝。
  - Playwright E2E 补充用例：验证跨组织 **User** 在顶栏切换 **Tenant** 后侧边栏菜单、表格数据与新发起导出均实时切换为目标租户上下文。

## Out of Scope

- 不包含独立物理分库分表（Database-per-Tenant / Schema-per-Tenant）架构，采用共享数据库 + `organization_id` + PostgreSQL RLS 隔离方案。
- 不包含 SaaS 商业计费、在线支付订阅与自动发票系统（后续按独立商业化域扩展）。
- 不包含租户独立自定义域名（White-label Custom Domain）路由绑定。

## Further Notes

- 数据库连接必须区分两个角色：发版迁移使用的具备 DDL 权限的迁移角色，以及 `apps/api` 运行期使用的无 `BYPASSRLS` 权限的受限应用角色，否则 PostgreSQL RLS 策略会被静默绕过。
- 多租户版本可作为独立的版本演进分支或主线 v2.0 里程碑交付，单租户版（Specs 01–09）通过稳定 Tag 保留干净的单租户基线。
