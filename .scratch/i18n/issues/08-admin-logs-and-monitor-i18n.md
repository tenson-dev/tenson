# 08: `apps/admin` 日志与系统监控模块三语化（迁移批次 3）

**What to build:** 将审计日志、登录日志与系统监控下的全部 5 个运维模块（在线会话、缓存监控、服务监控、定时任务、任务日志）以及对应后端运维元信息完整接入 `zh-CN` / `en-US` / `ja-JP` 三语词条，使运维与安全审计人员在任意 **Locale** 与 **Time Zone** 下均能清晰完成日志检索、会话强退、缓存巡检与调度排障。

**Blocked by:** 01: i18n 基础契约、偏好双层存储与热切换主干; 02: API 错误契约、静态 Zod 校验与 Better Auth/中间件本地化; 03: Medusa 风格多态 `sys_translations` 与字典多语言端到端闭环; 04: 全链路时区换算、外发邮件与 Excel / Export Job 跨语种闭环; 05: `@workspace/ui` 组件库硬编码收口与 `<html lang>` 自动继承

**Status:** ready-for-agent

- [ ] **Audit Log** 与 **Login Log** 页面及详情抽屉全部三语化：审计模块筛选标签复用 `@workspace/shared/i18n` 共享三语词条，操作状态与结果标签走多语种字典，日期范围筛选与时间列遵循当前 **Time Zone**；历史已落库的原始变更 Diff、摘要与失败原因保持原文展示不回溯改写。
- [ ] 在线 **Session** 监控页全部三语化（含当前会话标识、**Impersonation** 标识与强退会话确认弹窗）。
- [ ] 缓存监控与服务监控页面全部三语化：`apps/api` 缓存命名空间注册表（名称、说明与不透明句柄报错）按请求 **Locale** 输出三语元信息；服务监控自动刷新间隔选项、图表标题与系统指标卡片全部接入三语词条。
- [ ] **Scheduled Job** 与 **Job Log** 页面及任务表单/详情弹窗全部三语化：`apps/api` 内置任务处理器注册表（名称、描述、载荷提示）按请求 **Locale** 输出三语元信息；Cron 预设选项复用 `@workspace/shared/i18n` 的 `CRON_PRESETS` 三语词条；界面明示 Cron 表达式以 `UTC` 调度，同时将下次执行时间、未来 5 次触发预览与 **Job Log** 时间列按用户 **Time Zone** 渲染。
- [ ] 日志与监控模块生产源码零硬编码中文文案残留，且所有后端元数据接口变更如有 OpenAPI 影响已完成 `pnpm openapi:sync` 零漂移校验；通过 `pnpm check`（含词条三语一致性门禁）及受影响测试套件。
