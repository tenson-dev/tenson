# 09: Playwright 回归锁定、国际化 E2E 冒烟、Plop 脚手架与文档同步

**What to build:** 为整套后台全栈国际化与用户级 **Time Zone** 体系建立端到端真实浏览器验收防线、对齐代码脚手架与工程文档，确保既有中文回归基线在任意 CI 环境中零漂移，新增国际化和跨时区能力经过端到端验证并沉淀为长期团队规范。

**Blocked by:** 04: 全链路时区换算、外发邮件与 Excel / Export Job 跨语种闭环; 06: `apps/admin` 壳层、认证、工作台与个人中心三语化（迁移批次 1）; 07: `apps/admin` 系统管理模块三语化（迁移批次 2）; 08: `apps/admin` 日志与系统监控模块三语化（迁移批次 3）

**Status:** ready-for-agent

- [ ] Playwright 既有核心回归、个人中心与表格视图偏好套件在配置中显式锁定 `locale: "zh-CN"` 与 `timezoneId: "Asia/Shanghai"`，保证在英文环境 CI Runner 上稳定全绿无漂移。
- [ ] 新增独立国际化 E2E 冒烟套件，在真实 Chromium + 全栈服务下验证：
  - 登录页在 `zh-CN` / `en-US` / `ja-JP` 三语间切换，刷新后 SSR `<html lang>` 与首帧文案无闪烁一致且无控制台水合警告；
  - 已登录 **User** 在顶栏热切换语种及在个人中心保存 **Locale** 与 **Time Zone** 后，刷新与重新登录自动恢复；
  - **Impersonation** 期间界面与接口始终维持操作者自身的 **Locale** 与 **Time Zone**，模拟期间切换偏好不改写目标 **User** 的持久化设置；
  - 切换语种时 **Dictionary** 状态标签瞬时刷新，触发 API 校验/业务错误返回对应语种提示；
  - 切换非本地 **Time Zone**（如 `UTC` 或 `America/New_York`）后，列表时间戳展示与自然日范围筛选结果完全一致。
- [ ] 更新 Plop 脚手架模板（管理端页面、表单弹窗、API Schema 与 Service 模板），使后续新生成代码默认使用 `useTranslations` 与结构化校验/错误键。
- [ ] 同步更新 `apps/web` 文档站相关架构与功能章节（说明后台三语国际化、`use-intl` 架构、`sys_translations` 动态翻译与用户级 **Time Zone** 规范）及受影响工作区 `AGENTS.md`，验证 `apps/web` 静态构建零警告通过。
- [ ] 全仓执行 `pnpm openapi:check`、`pnpm check`（含词条 Key 与 ICU 占位符三语一致性门禁）、全工作区单测/集成测试与 Playwright E2E 套件全部通过。
