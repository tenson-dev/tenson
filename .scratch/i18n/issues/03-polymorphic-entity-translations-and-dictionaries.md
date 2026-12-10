# 03: Medusa 风格多态 `sys_translations` 与字典多语言端到端闭环

**What to build:** 按 ADR-0010 落地可复用的动态 **Entity Translation** 底座并打通 **Dictionary** 与 **Dictionary Item** 全链路多语言：管理员可在字典与字典项的新建/编辑弹窗中内嵌维护 `en-US` 与 `ja-JP` 译文，系统开箱内置的 5 个字典自带完整三语译文，英文或日文界面支持按对应语种检索与排序字典，所有页面的状态标签、下拉框与表格字典筛选在切换 **Locale** 时零额外请求瞬时更新，删除字典或字典项时同事务彻底清理关联译文不留孤儿。

**Blocked by:** 01: i18n 基础契约、偏好双层存储与热切换主干

**Status:** ready-for-agent

- [ ] `@workspace/db` 新增多态翻译表 `sys_translations`（`id`、`entity_type`、`entity_id text`、`locale`、`translations jsonb`、`created_at`、`updated_at` 及唯一索引 `UNIQUE(entity_type, entity_id, locale)`）并生成可重复执行的 Drizzle SQL 迁移；保留 `sys_dict_types.name` 与 `sys_dict_data.label` 作为默认语种（`zh-CN`）强制非空兜底列，`remark` 维持单语种。
- [ ] `apps/api` 新增 `translations` 模块与代码级可翻译实体白名单注册表（首期注册 `dict_type: ["name"]` 与 `dict_item: ["label"]`），集中提供 `applyTranslations`、`listEntityTranslations`、`upsertEntityTranslations` 与事务内 `deleteByEntity`；写入层严格拒绝或剥离默认语种（`zh-CN`）与空白字符串，某语种下所有字段清空时自动删除对应翻译行；读取回退严格使用 `NULLIF(btrim(...), '')` 防止空字符串遮蔽默认值。
- [ ] 核心初始化播种脚本幂等为 5 个内置 **Dictionary** 及其全部 **Dictionary Item** 写入 `en-US` 与 `ja-JP` 的 **Entity Translation**，重复执行播种仅补齐缺失语种键，绝不覆盖管理员手工修改的译文。
- [ ] `dictionaries` 服务与 OpenAPI 契约升级：`dict:type:{code}` Redis 缓存回源时一次批量水合全部有效字典项及其三语译文；`GET /api/dictionaries/by-code/{code}` 同时返回按请求 **Locale** 投影的 `label` 与全语种 `labels` 映射；`listTypes` 关键词搜索支持跨语种匹配名称与编码，按名称排序依据当前 **Locale** 解析后的有效显示名排序；管理端字典与字典项 CRUD 支持读写多语种译文并记录 **Audit Log** Diff，删除实体时在同一数据库事务内调用 `deleteByEntity` 清理孤儿译文；同步完成 `pnpm openapi:sync` 且零漂移。
- [ ] `apps/admin` 字典与字典项的新建/编辑弹窗内嵌支持填写 `en-US` 与 `ja-JP` 译文（选填，留空自动回退默认中文）；`DictTag`、`DictSelect` 与 `DataTableDictionaryFilter` 优先按当前激活 **Locale** 从 `labels` 映射解析显示标签，实现切换语言零重拉瞬时刷新。
- [ ] 补齐真实 PostgreSQL + Redis 集成测试，验证 `sys_translations` 读写、默认语种拒绝、空白串剥离与空行自动清理、删除实体无孤儿翻译残留、幂等播种不覆盖手工修改、公开接口 `label`+`labels` 与缓存失效、以及三语关键词检索与排序，确保 `pnpm check` 与受影响测试全绿。
