# 04: 按业务归档 Admin 组件、状态与偏好测试

**What to build:** 后台开发者可以在 Admin 单独验证表单、权限、列表和地区偏好。组件与状态测试按业务查找，通用控件行为由 UI 包负责。（第 2 批 · [用户故事 1、2、8、16](../spec.md#user-stories)）

**Blocked by:** [03 由 UI 包独立验证通用控件与 Locale](03-ui-components-and-locale.md)

**Status:** resolved

- [x] 核对 Admin 原有 47 个文件的去向。扣除已移交 UI 的 1 个以及由后续架构与服务器工单负责的 2 个混合文件，本单以其余 44 个文件为起点，逐项登记用例、运行环境和跳过状态。
- [x] 业务组件按现有主题归入 `components`，状态、请求与表格偏好归入 `lib`，地区偏好与词条行为归入 `i18n`，跨场景的测试准备逻辑归 `support`。同一主题下区分交互与 SSR 行为。
- [x] 定向验证表单绑定、**Permission** 守卫、业务表格和日志日期筛选。按 **User** 保存、重置视图及 **Impersonation** 的隔离规则保留原有断言，真实浏览器刷新由 Playwright 验证。
- [x] 无 Docker 时能运行迁移后的普通用例。Node 和 DOM 环境与迁移前一致，类型检查和 Lint 覆盖新目录，生产 JSX 约束仍然生效。
- [x] 更新 Admin 测试约定。整包测试仍收集尚待拆分的架构与服务器检查，核对迁移前后用例映射并通过 `pnpm check`。

## Comments

### 迁移核对

原有 47 个文件共 231 项。工单 03 已将 1 个文件的 9 项 **Locale** 用例移交 UI。本单迁移 44 个文件、209 项用例，保留 2 个混合文件的 13 项检查供工单 06 拆分。下表按 `tests` 内的目录列出各文件及参数展开后的用例数，所有文件均无显式跳过。

| 目录                                    | Node（182 项）                                                                                       | happy-dom（27 项）                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `components`                            | controlled-file-uploader 5、dict-tag 5、header-export-center 5、notice-preview-dialog 6、user-menu 4 | admin-form 6、command-menu 1、notice-inbox-reader 4 |
| `components/account`                    | security 3                                                                                           | —                                                   |
| `components/data-table`                 | ssr 3                                                                                                | view-and-selection 4                                |
| `components/logs`                       | audit-diff-sheet 1                                                                                   | —                                                   |
| `components/logs/log-date-range-filter` | ssr 1                                                                                                | interaction 2                                       |
| `components/monitor`                    | echarts-panel 2、queue-board-link 2、server-monitor-helpers 4                                        | —                                                   |
| `components/monitor/job-form-draft`     | values 9                                                                                             | interaction 1                                       |
| `components/system`                     | config-table-cells 2、user-import-dialog 7                                                           | notice-readers-dialog 3、settings-group-form 6      |
| `i18n`                                  | document-title 1、preferences 5、regional-preferences-controller 6                                   | —                                                   |
| `lib` 登录与权限                        | auth-bootstrap 24、rbac-ui 8、redirect 3                                                             | —                                                   |
| `lib` 请求与操作                        | api-action 6、confirm-action 2、download 2、file-transfer 6、query-keys 4                            | —                                                   |
| `lib` 通知与监控                        | export-center 2、notice-inbox 5、realtime 5、sentry 4                                                | —                                                   |
| `lib` 表格与展示                        | color-scheme 5、date 5、format 5、sort-order 3、table-search 7、table-view-preferences 15            | —                                                   |

表格原有的 `admin-data-table` 与 `server-data-table` 分别验证视图和选择状态、服务端渲染。日志筛选与 **Scheduled Job** 草稿的交互用例从各自的 `.react.test.tsx` 移入同主题的 `interaction.test.tsx`。7 个测试文件共用的地区偏好绑定从 `test-utils` 移至 `tests/support`。

### 验证记录

- 将 Docker 地址指向不可用的套接字并禁止加载 Testcontainers，未构建 Admin。单独运行表单绑定、**Permission** 守卫、业务表格、日志日期筛选和视图偏好的 39 项测试，全部通过。
- 归一化导入与模拟模块的路径后，用 TypeScript 语法树逐文件比对，迁移前后测试主体一致，保留 806 处 `expect` 调用。
- `pnpm --filter @tenson/admin test --maxWorkers=2` 报告 46 个文件的 222 项全部通过，逐文件核对参数、完整标题、运行环境和状态均一致。架构 8 项、服务器 5 项仍由原文件收集，其中 2 项依赖构建产物，按原逻辑提前返回，工单 06 负责实际产物验证。
- 用临时样例验证生产 JSX 禁用原生输入框，源码和测试均拦截受限依赖。样例已清理，`pnpm check` 通过。
