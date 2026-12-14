import type { DataScope } from "../../data-scope";
import { CRON_PRESETS, type CronPresetExpression } from "../../jobs";
import { AUDIT_ACTION_MODULES, PERMISSION_CATALOG, type PermissionCode } from "../../permissions";
import validation from "./validation/zh-CN";

export default {
  permissions: Object.fromEntries(
    PERMISSION_CATALOG.map(({ code, name }) => [code, name]),
  ) as Record<PermissionCode, string>,
  auditModules: Object.fromEntries(AUDIT_ACTION_MODULES.map(({ value, label }) => [value, label])),
  cronPresets: Object.fromEntries(
    CRON_PRESETS.map(({ expression, label, description }) => [expression, { label, description }]),
  ) as Record<CronPresetExpression, { label: string; description: string }>,
  dataScopes: {
    ALL: "全部数据",
    CUSTOM: "自定义部门",
    DEPT: "仅本部门",
    DEPT_AND_CHILD: "本部门及以下",
    SELF: "仅本人",
  } satisfies Record<DataScope, string>,
  sessionRevocation: {
    forced: "您的当前会话已被管理员强制下线，请重新登录",
    forcedAll: "管理员已强制下线您的全部活跃会话，请重新登录",
    ownDevice: "此设备已从账户安全页退出，请重新登录",
    passwordChanged: "密码已修改，此设备已退出，请重新登录",
    passwordReset: "密码已重置，请使用新密码重新登录",
    banned: "您的用户已被管理员停用，当前会话已强制下线",
    bannedWithReason: "您的用户已被管理员停用（{reason}），当前会话已强制下线",
    deleted: "您的用户已被管理员删除，当前会话已强制下线",
    operatorRevoked: "模拟登录操作人的会话已被管理员强制下线，当前会话已终止",
  },
  settings: {
    groups: { general: "基础设置", security: "安全策略", retention: "数据留存" },
    fields: {
      exportRetentionDays: {
        label: "导出文件保留天数",
        description: "异步导出文件在对象存储中的保留天数。请输入 1 至 365 之间的整数。",
      },
      auditRetentionDays: {
        label: "操作审计日志保留天数",
        description: "请输入 0 至 3650 之间的整数。0 表示永久保留操作审计日志。",
      },
      loginRetentionDays: {
        label: "登录日志保留天数",
        description: "请输入 0 至 3650 之间的整数。0 表示永久保留登录日志。",
      },
      jobRetentionDays: {
        label: "任务日志保留天数",
        description: "请输入 0 至 3650 之间的整数。0 表示永久保留任务日志。",
      },
      passwordRequireUppercase: {
        label: "要求大写字母",
        description: "新密码至少包含一个大写字母。",
      },
      passwordRequireLowercase: {
        label: "要求小写字母",
        description: "新密码至少包含一个小写字母。",
      },
      passwordRequireSymbol: { label: "要求符号", description: "新密码至少包含一个标点或符号。" },
      passwordHistory: {
        label: "密码防复用次数",
        description: "禁止复用最近使用的密码，包含当前密码。设为 0 时关闭。",
      },
      passwordExpiryDays: {
        label: "密码有效天数",
        description: "到期后须先修改密码才能继续使用后台。设为 0 时关闭。",
      },
      passwordMinLength: {
        label: "用户密码最小长度",
        description:
          "设置创建用户、重置密码、Excel 导入、修改密码和找回密码所需的最少字符数。请输入 8 至 64 之间的整数。",
      },
      defaultLocale: {
        label: "全局默认语言",
        description: "当个人偏好和浏览器语言均未匹配时使用。后台任务告警也使用此语言。",
        options: { "zh-CN": "简体中文", "en-US": "英语（美国）", "ja-JP": "日语" },
      },
      defaultTimezone: {
        label: "全局默认时区",
        description: "用于尚无时区偏好的首屏，以及后台任务告警中显示的时间。可搜索 IANA 时区名称。",
      },
      siteName: {
        label: "站点名称",
        description: "在登录页面、后台导航、浏览器标题及密码重置邮件中显示，长度为 1–60 个字符。",
      },
    },
  },
  validation,
};
