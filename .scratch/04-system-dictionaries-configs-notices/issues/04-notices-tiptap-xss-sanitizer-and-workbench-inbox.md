# 04: 实现通知公告（XSS 消毒、已读统计）、Tiptap 富文本编辑与工作台公告中心

**What to build:** 交付 **Notice** 全链路发布管理与已读收件箱接口（含服务端严格 HTML 白名单 XSS 消毒与 `sys_notice_reads` 幂等已读/未读统计），在 `apps/admin` 集成 Tiptap 3 富文本编辑器完成 `/system/notices` 管理页并在工作台 `/` 提供未读公告卡片与安全预览。

**Blocked by:** 01-dict-config-notice-schema-seed-and-permissions, 02-dictionaries-api-redis-cache-and-admin-ui

**Status:** resolved

- [x] 在 `apps/api` 集成严格白名单 HTML 消毒器 `html-sanitizer.ts` 及单测，过滤 `<script>`、`on*` 事件属性、`javascript:` URL 等载荷同时保留标题、列表、粗斜体、链接、代码块与表格
- [x] 在 `apps/api/src/modules/notices/` 实现管理端 CRUD / 发布 / 撤回接口（受 `system:notice:*` 保护，发布需 `system:notice:publish`）及全员已登录 **User** 可用的 `/api/notices/inbox`、`/api/notices/inbox/{id}`（草稿不可见返回 `404`）与幂等已读标记 `POST /api/notices/inbox/{id}/read`
- [x] 在 `apps/api/src/notices.integration.test.ts` 用真实 Testcontainers 验证草稿/发布/撤回流转、草稿隔离、已读幂等写入与未读计数、XSS 载荷服务端消毒生效及缺权 `403`
- [x] 在 `@workspace/ui` 共享包集成 Tiptap 3（统一版本 `3.35.1` 并开启 `immediatelyRender: false` 保障 SSR 安全），封装 `<RichTextEditor/>` 与 `<RichTextViewer/>` 只读安全预览组件，交付 `/system/notices` 管理页、更新静态菜单与命令面板，并在工作台 `/` 增加未读公告中心与一键标记已读预览

**Resolution note:** Implemented strict allowlist HTML sanitizer (`apps/api/src/lib/html-sanitizer.ts` + 3 unit tests), Notices admin & authenticated User inbox OpenAPI module (`apps/api/src/modules/notices/` + Testcontainers integration tests), shared Tiptap 3.35.1 `<RichTextEditor/>` / `<RichTextViewer/>` in `@workspace/ui` (`immediatelyRender: false` + SSR tests), `/system/notices` management page, menu registration, and `/` workbench unread notice inbox card with one-click mark-read preview.
