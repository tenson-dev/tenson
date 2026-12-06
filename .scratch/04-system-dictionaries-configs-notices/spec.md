# Spec 04: 数据字典、全局参数与通知公告

**Status:** resolved
**Depends on:** 03-org-tree-and-rbac-datascope
**Related ADRs:** ADR-0001, ADR-0002, ADR-0005

## Problem Statement

随着后台模块增多，状态标签（启用/停用、性别、公告类型、任务状态等）、可运行期调节的系统参数以及面向内部全员的通知公告若全部硬编码在代码中，任何微调都需要重新发版，且列表展示、下拉选择与后续表格导入导出容易出现前后端枚举值漂移。

## Solution

建立中后台高频通用系统配置能力：在后端实现带 Redis 按键缓存与精准变更失效的 **Dictionary** / **Dictionary Item** 管理、**System Config** 参数管理与 **Notice** 通知公告管理；在前端封装复用的 `useDict` Hook、`<DictTag/>` 标签翻译组件、参数管理界面以及集成 Tiptap 富文本编辑器的公告发布与安全预览体验。

## User Stories

1. 作为系统管理员，我希望创建、编辑、搜索和删除 **Dictionary** 类型（唯一 `code`、名称、状态、备注），以便统一管理全系统枚举分类。
2. 作为系统管理员，我希望在某个 **Dictionary** 下增删改查 **Dictionary Item**（值、显示标签、展示样式/颜色变体、排序、默认标识与启用状态），以便在不重新发版的情况下调整下拉项与状态展示。
3. 作为系统管理员，我希望在尝试删除仍包含 **Dictionary Item** 的 **Dictionary** 时收到拒绝提示，且修改字典或字典项后对应 Redis 缓存立即失效，以便业务页面立刻看到最新选项。
4. 作为前端开发者与后台 **User**，我希望通过统一的 `useDict(typeCode)` 与 `<DictTag/>` 组件自动将后端编码值翻译为带语义颜色的中文状态标签并驱动表单下拉选项，以便各业务模块表格和表单零重复硬编码枚举。
5. 作为系统管理员，我希望增删改查 **System Config** 全局参数（唯一 `key`、参数名称、`value`、是否内置参数标识、备注），并禁止删除内置系统参数，以便在运行期安全调节系统行为（例如初始默认密码策略、导出默认保留天数等）。
6. 作为系统管理员，我希望在修改 **System Config** 后自动失效对应 Redis 缓存，以便依赖该参数的后端服务与前端页面无需重启即可生效。
7. 作为后台管理员，我希望使用富文本编辑器（支持标题、列表、粗体/斜体、链接、代码块与表格）起草、编辑、发布、撤回或删除 **Notice**（区分“通知”与“公告”类型，支持草稿/已发布状态），以便向内部人员发布正式运维与业务通告。
8. 作为普通 **User**，我希望在工作台或公告中心查看所有已发布的 **Notice** 列表、点击打开排版清晰的公告详情预览，并标记已读状态，以便及时获知系统维护与业务通知。
9. 作为安全管理员，我希望富文本公告内容在服务端落盘或前端渲染前经过严格 HTML 消毒处理，以便彻底杜绝经由公告内容注入存储型 XSS 脚本。
10. 作为后台 **User**，我希望所有字典、参数与公告的管理写操作都受细粒度 **Permission** 守卫控制，而只读字典查询与已发布公告阅读对已登录 **User** 按权限开放，以便既保证安全又不阻碍日常业务界面渲染。

## Implementation Decisions

- **数据模型（`@workspace/db`）**：
  - `sys_dict_types`（`id BIGINT IDENTITY`、`code TEXT UNIQUE NOT NULL`、`name`、`status`、`remark`、`created_at`、`updated_at`）。
  - `sys_dict_data`（`id BIGINT IDENTITY`、`dict_type_id BIGINT REFERENCES sys_dict_types(id)`、`label`、`value`、`tag_variant`、`sort_order`、`is_default`、`status`、`remark`），对 `(dict_type_id, value)` 加唯一约束。
  - `sys_configs`（`id BIGINT IDENTITY`、`config_key TEXT UNIQUE NOT NULL`、`name`、`config_value TEXT NOT NULL`、`is_builtin BOOLEAN DEFAULT false`、`remark`、`updated_by TEXT REFERENCES "user"(id)`、`created_at`、`updated_at`）。
  - `sys_notices`（`id BIGINT IDENTITY`、`title`、`notice_type`、`content JSONB` 结构化 Tiptap JSON 文档、`status` 草稿/已发布、`published_at TIMESTAMPTZ`、`created_by TEXT REFERENCES "user"(id)`、`created_at`、`updated_at`），并补充 `sys_notice_reads`（联合主键 `notice_id`, `user_id` + `read_at`）以支持未读计数与已读标记（为 Spec 06 实时公告红点铺路）。
  - 在幂等 `seed` 中初始化系统基础 **Dictionary**（如账号状态、通用启停、公告类型、任务状态、日志结果）与基础 **System Config**，并同步新增模块 **Permission** 码。
- **Redis 缓存策略**：
  - **Dictionary** 按 `dict:type:{code}` 缓存启用的 **Dictionary Item** 列表；任何对该字典类型或字典项的写操作立即精准删除对应缓存键，并提供受权手动刷新缓存接口。
  - **System Config** 按 `config:key:{key}` 缓存参数值，修改或删除时精准失效对应键。
- **富文本与安全校验**：
  - `@workspace/ui` 集成 Tiptap 3 富文本编辑器完成 **Notice** 的 JSON 编辑与只读渲染（全程零 `dangerouslySetInnerHTML`）。
  - `@workspace/shared` 与 `apps/api` 在保存 **Notice** 内容前执行严格的 Tiptap JSON AST 白名单校验（拒绝非法节点/标记类型、`javascript:`/`//` 链接协议与超大/超深文档，自动剥离未知属性并强制安全 `rel`），从结构层根治存储型 XSS。
- **前端复用封装（`@workspace/ui` & `apps/admin`）**：
  - 提供基于 TanStack Query 的 `useDict(code)` Hook、`<DictTag code={...} value={...} />` 与 `<DictSelect/>` 组件，统一接入后续全部业务表单与表格（同时将 Spec 03 中的用户/角色/部门状态展示切换为字典驱动）。
  - 交付字典管理（左字典类型 + 右字典项管理或详情页）、参数配置管理、通知公告管理与工作台未读公告列表。

## Testing Decisions

- **测试原则**：通过真实 HTTP 接口、真实 PostgreSQL 与 Redis 验证缓存一致性、唯一约束、内置保护与 XSS 消毒结果，不依赖 Mock 缓存层。
- **测试接缝与覆盖模块**：
  - 后端集成测试（Hono `app.request()` + Testcontainers PostgreSQL 17 & Redis 7）：
    - **Dictionary** 与 **Dictionary Item** CRUD、重复 `code`/`value` 冲突拦截、含子项字典禁止删除、修改字典项后查询接口立即返回最新值且 Redis 缓存正确更新。
    - **System Config** CRUD、内置参数禁止删除、更新后即时读到最新配置值。
    - **Notice** 草稿/发布状态流转、已读标记幂等写入、未读数统计，以及提交含 `<script>`/`onerror` 载荷时服务端消毒生效。
    - 所有管理写接口缺失对应 **Permission** 时返回 `403`。
  - 前端组件测试：验证 `<DictTag/>` 对有效值、缺失值与加载态的渲染表现。

## Out of Scope

- 不包含公告发布时的实时浏览器推送红点（归属 Spec 06，通过 SSE 订阅消费本 Spec 建立的公告与未读模型）。
- 不包含 **Dictionary** 驱动的 Excel 导入导出双向翻译（归属 Spec 08，直接复用本 Spec 提供的字典查询能力）。
- 不包含公告附件上传至对象存储（归属 Spec 08 完成后按需扩展）。

## Further Notes

- `sys_notice_reads` 在本 Spec 即落库，使 Spec 06 接入 SSE 推送时无需返工表结构，只需在发布公告事件后广播通知并刷新前端未读查询即可。
