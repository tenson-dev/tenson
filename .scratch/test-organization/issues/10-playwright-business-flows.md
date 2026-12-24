# 10: 按业务组织 Playwright 回归并保留串行流程

**What to build:** 浏览器测试维护者可以按业务单独复现失败。依赖同一批数据的操作仍按顺序完成，独立场景无需等待其他测试文件创建数据。（第 4 批 · [用户故事 2、8、14、16](../spec.md#user-stories)）

**Blocked by:** [09 统一六个测试入口并核对收集范围](09-test-command-contracts.md)

**Status:** resolved

- [x] 以原有 9 个 Playwright 文件为盘点起点，按完整标题、浏览器项目、登录身份、初始数据、串行关系和清理动作记录场景。逐项确认综合回归和列表边界文件中的独立用例去向。
- [x] 在根级 `e2e` 按业务归档，使用 `*.spec.ts`，保留共用的 `helpers`。核对 **Session**、**Department**、**Role**、**Data Scope**、**User**、**Notice**、**System Setting**、表格、导出、监控及地区偏好等场景。
- [x] 共用前置数据且有顺序依赖的步骤留在同一流程，保持原有登录、串行与清理语义。独立业务组在同源服务栈上单独运行时不依赖其他文件的执行顺序。
- [x] 验证 API 测试服务仍可启动。定向运行 **Notice** 撤回与重发、表格刷新恢复、跨 **User** 隔离及 **Impersonation** 等场景，保留语种和 **Time Zone** 前置条件。
- [x] 核对 Playwright 收集清单和参数，运行完整 `pnpm test:e2e` 并检查清理结果。确认无遗漏、重复或新增跳过，`pnpm check` 通过。

## Comments

### 验证结果

- 2026-12-12 在隔离的 PostgreSQL、Redis、RustFS 和 Mailpit 上迁移并写入种子数据，通过 `pnpm --filter @tenson/api dev:e2e` 和 Vite 启动同源服务。第一套环境定向验证 Notice 撤回与重发、表格刷新、跨 User 与 Impersonation、邮件找回和列表边界，10 项全部通过。
- 在全新服务栈运行 `pnpm test:e2e`，41 项一次通过，无跳过、重试或重复。两轮清理均成功，按项目检查确认容器、卷和网络无残留。
- 对照原始 9 个文件、`pnpm test:e2e --list` 和实跑报告，现有 17 个文件。41 个完整标题、浏览器项目、预期状态和串行标记一致。逐项比较测试体，仅 3 项增加了列表就绪等待。
- 基线 CI 中，第 101 个 Role、失效页码和刷新后恢复视图的断言都在列表仍显示骨架行时超时。现在等分页摘要可见后再核对行数据和视图，保留原断言和超时。
- 独立执行 `pnpm exec tsc -p e2e/tsconfig.json --noEmit` 和 `pnpm check` 均通过。

### 用例去向

以下均为 `chromium`，文件相对 `e2e/`，省略 `.spec.ts`。默认使用 `zh-CN` 和 `Asia/Shanghai`，其余地区条件列在对应场景中。每项使用独立的浏览器上下文，关闭时一并释放页面拦截和本地存储。共用的 `E2EAdminFixtures` 合并已登记的数据与同一测试命名空间的遗留项，先删除 User 和 Role，再按登记的逆序删除 Department，最后释放请求上下文。

保留 `workers: 1`、`fullyParallel: false` 和原重试设置。`Core E2E Regression Suite` 的 5 步仍在同一串行组，第 3 至 5 步使用第 2 步创建的数据。其余场景无需其他文件准备数据。

#### `account-center`

- **个人中心与账号安全 › 从用户菜单进入个人中心，更新姓名并刷新后保持最新值**。新建 User A，组结束时清理。
- **个人中心与账号安全 › 改密及设备退出通过实时事件让另一浏览器下线**。新建 User B，打开两个浏览器上下文，关闭远端后随组清理。
- **个人中心与账号安全 › 从收件箱打开找回链接，设置新密码并重新登录**。独立 User 和 Mailpit 收件箱，随组清理 User。
- **个人中心与账号安全 › 模拟登录时个人中心只读，结束模拟后恢复原操作者会话**。Super Admin 模拟独立 User，退出模拟后随组清理。

#### `core-regression`

- `users/access-and-sessions` · **Core E2E Regression Suite › 1. Sign-in error, Super Admin navigation, and sign-out**。根 Department 和种子 Super Admin，先验证错误登录，再正常登录并退出。
- `users/access-and-sessions` · **Core E2E Regression Suite › 2. Department, DEPT Data Scope Role, User creation and cross-department isolation**。Super Admin 新建两个 Department、一个 DEPT Role 和 User A、B，切换到 A 核对可见范围。
- `users/access-and-sessions` · **Core E2E Regression Suite › 3. List filtering, pagination URL Search Params and hard reload state restoration**。Super Admin 按 A 筛选，核对 B 不可见，保留两名 User。
- `users/access-and-sessions` · **Core E2E Regression Suite › 4. Excel export supports synchronous .xlsx download and asynchronous Export Job center**。Super Admin 按 A 同步导出，再用全表触发 Export Job，导出阈值为 1。
- `users/access-and-sessions` · **Core E2E Regression Suite › 5. Real-time online Session forced logout pushes SSE modal and rejects subsequent navigation**。A 与 Super Admin 分别登录，强退 A。关闭两个上下文并按依赖顺序清理整组数据。
- `notices/authoring` · **通知公告草稿在重新打开列表后仍能预览保存的正文**。Super Admin 新建草稿，按版本删除。
- `monitoring/cache` · **缓存监控可切换权限快照与数据字典命名空间**。Super Admin 只读查询种子命名空间。

#### `i18n`

- **匿名首帧 › 登录页以浏览器语言 SSR，并在三语之间原地切换**。匿名浏览器使用 ja-JP、America/New_York。
- **账户偏好即时生效，刷新和另一浏览器重新登录均用已保存偏好渲染首帧**。独立 User 使用两个浏览器上下文，第二个浏览器设为 en-US、America/New_York，关闭并清理。
- **顶栏切换 Locale 时更新时区文案并保留未保存的选择**。独立 User 切换三语，保存 Asia/Shanghai 后清理。
- **模拟登录沿用操作者的偏好，请求使用同一语言和时区，更新仅保存到 Cookie**。Super Admin 使用 en-US、America/New_York 模拟偏好为 ja-JP、Asia/Tokyo 的 User，停止模拟并清理。
- **字典与错误随语种更新，UTC 时间戳与自然日筛选使用相同边界**。DEPT Role 的独立 User 对照 UTC 和 Asia/Shanghai，清理 User 和 Role。

#### `list-boundaries`

- `dictionaries` · **指定第二页的字典时只加载该字典，并在编辑时使用同一字典项**。Super Admin 在目录第 101 项读取种子字典 sys_notice_type，详情走真实接口。
- `users/role-assignment` · **新增和编辑用户都能选择第 101 个角色，保存后重新打开仍勾选**。Super Admin 建立 User 和 Role，将该 Role 放到选项第 101 位，结束后清理两者。
- `notices/authoring` · **公告起草人只看到可用操作，过期编辑会提示并刷新列表**。SELF Role 的起草人和 Super Admin 并行编辑，删除 Notice 后清理 User、Role。
- `notices/authoring` · **新建公告使用公告类型字典的有效默认项**。Super Admin 在当前页面设置字典默认项，不提交新 Notice。
- `roles` · **失效页码回到最后一页并保留关键词和每页条数**。Super Admin 读取种子 Role super_admin，从第 2 页校正至末页。
- `notices/inbox` · **接收人标记末页已读后可继续阅读，撤回会同步关闭详情并刷新未读数**。Super Admin 补齐末页，独立收件人标记已读，删除全部测试 Notice 并清理 User。
- `audit-log` · **操作审计支持筛选 202 已受理**。Super Admin 筛选 Audit Log，只读。
- `exports` · **导出抽屉显示服务端门槛，并能从 20 条失败记录翻到有效文件**。Super Admin 查看 20 条失败记录和 1 条可下载记录，数据限于当前页面。
- `monitoring/scheduled-jobs` · **定时任务的操作列在各档密度下都保留按钮两侧的内边距**。Super Admin 查看启用、暂停两种状态，数据限于当前页面。
- `monitoring/scheduled-jobs` · **任务分组和日志筛选使用完整的定时任务选项**。Super Admin 在 105 个选项中跨页选择任务，按真实日志请求验证。

#### `notice-lifecycle` → `notices/lifecycle`

- **公告更正前先撤回，重发后原读者须重新确认**。Super Admin 发布、更正，独立读者再次确认，删除 Notice 并清理 User。

#### `notice-realtime` → `notices/realtime`

- **撤回末页唯一未读公告时回到有效页，快速重发只显示本轮正文**。Super Admin 连续撤回与重发，独立读者核对收件箱，删除全部测试 Notice 并清理 User。

#### `system-settings`

- **系统设置从默认值初始化，站点名称跨页面即时生效并可恢复默认**。Super Admin 从默认设置开始，结束后重置 general。
- **更新密码最小长度后表单使用新阈值，既有密码仍可登录**。Super Admin 与既有密码的独立 User，重置 security 并清理 User。
- **更新全局地区偏好后匿名首帧与设备时区同步，新会话保留个人显式偏好**。Super Admin、匿名、两名 User，浏览器使用 fr-FR、America/New_York。关闭上下文，重置 general 并清理 User。
- **参数管理标注受管键并阻止越界、改名占用和删除**。Super Admin 创建受管与自定义参数，删除自定义项并重置 security。
- **通过参数管理创建和编辑站点名称后立即更新当前页面**。Super Admin 从默认站点名开始，结束后重置 general。
- **编辑敏感自定义参数时可显式清空，留空编辑保留原值**。Super Admin 创建敏感自定义参数，结束后删除。

#### `table-view-preferences`

- **表格视图偏好 › 视图设置即时生效，刷新与路由往返后恢复，重置清除已保存的视图**。Super Admin 按新增 User A 筛选，重置视图，组结束后清理。
- **表格视图偏好 › 同一浏览器中的 User 分别保存视图，Impersonation 调整与重置仅在当前会话生效**。Super Admin 与新增 User B 在同一浏览器切换，结束模拟后随组清理 User 和 DEPT Role。
- **表格视图偏好 › 损坏快照使用默认视图，旧快照保留有效偏好并恢复新增列**。Super Admin 在独立上下文写入损坏和旧版快照。
- **表格视图偏好 › 视图设置在小视口滚动列列表并保留底部操作**。Super Admin 在 Role 列表调整视口。
- **表格视图偏好 › 宽屏铺满容器，窄屏拖拽和横向滚动时操作列保持固定**。Super Admin 在在线 Session 列表切换宽窄视口。

#### `user-batch-status` → `users/batch-status`

- **用户管理按跨页勾选的有效目标批量启停，取消和失败保留选择**。Super Admin 创建 5 名 User 并预先停用一名，结束后清理全部测试 User。
- **普通管理员全选本页时跳过本人和受保护的超级管理员**。普通管理员、另一名 User 和种子 Super Admin，清理测试 User 与 ALL Role。

### 审查复验

[`8212c21` 的 CI](https://github.com/tenson-dev/tenson/actions/runs/48961958574) 中 Chromium 通过 39 项。两项超时时仍显示加载行，操作审计的脚本约 6 秒加载完成，用户列表的请求在约 6 秒时才发出，随后返回 200。

列表在有记录时等待“显示第 … 条，共 … 条”，空列表等待“共 0 条记录”。审计、公告与定时任务原 4 处摘要可见检查统一使用 `waitFor({ state: "visible" })`。失效页码额外核对“显示第 1–1 条，共 1 条”。批量启停仍检查本人和受保护用户的选择框禁用状态，筛选与行数据断言、超时配置和流程顺序保持不变。

在独立同源服务栈定向运行操作审计、批量启停 2 项、定时任务 2 项、公告默认项、第 101 个 Role、失效页码与表格视图刷新，Chromium 9 项均通过，运行后已清理容器、卷与网络。
