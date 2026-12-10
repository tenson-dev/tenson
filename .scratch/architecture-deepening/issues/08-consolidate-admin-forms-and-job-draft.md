# 08: 基于绑定字段原语收口 Admin 表单并加深 Scheduled Job 草稿模块

**What to build:** 基于已安装的 TanStack Form 绑定机制构建统一的后台表单模块，在单点收口所有表单字段的无障碍属性联动、失焦校验、国际化错误展示与弹窗提交关闭生命周期，同时将 **Scheduled Job** 弹窗中异步处理器加载后的有效草稿与默认负载解析收敛进草稿模块，消除双份重复逻辑并补齐测试。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 基于 `@tanstack/react-form` 的 `createFormHook` 建立统一的后台绑定表单模块，覆盖文本、多行文本、密码、手机号、部门树选择、下拉选择、分段控件与数字等高频字段，统一落实 `htmlFor`、`aria-labelledby`、`aria-describedby`、`aria-invalid`、`onBlur`、`isFieldInvalid` 与国际化校验错误展示
- [ ] 将现有登录、找回/重置密码、个人中心与 11 个系统/监控管理弹窗迁移至统一绑定表单模块与一致的弹窗提交/pending/关闭契约，删除被替代的 5 个浅层局部字段包装，同时保留角色权限树等高定制控件的组合扩展能力
- [ ] 将 **Scheduled Job** 表单中处理器列表异步加载后的有效处理器回退与默认负载文本解析收口进草稿模块，使界面展示、前端 Schema 校验与提交构建消费同一份有效草稿，消除弹窗内两处重复判断与静默返回无反馈的问题
- [ ] 补齐绑定表单模块的无障碍与校验翻译测试以及 **Scheduled Job** 异步处理器回填与负载解析测试；满足 `apps/admin` 生产 JSX 原生标签零命中守卫，同步更新 `apps/admin` 的 `AGENTS.md`，全仓 `pnpm check` 与 `apps/admin` 测试全绿
