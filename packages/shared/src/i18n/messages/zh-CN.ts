import type { DataScope } from "../../data-scope";
import { CRON_PRESETS, type CronPresetExpression } from "../../jobs";
import { type AuditActionModuleValue, PERMISSIONS, type PermissionCode } from "../../permissions";
import validation from "./validation/zh-CN";

export default {
  permissions: {
    [PERMISSIONS.SYSTEM]: "系统管理",
    [PERMISSIONS.SYSTEM_DEPT_LIST]: "部门管理",
    [PERMISSIONS.SYSTEM_DEPT_CREATE]: "新增部门",
    [PERMISSIONS.SYSTEM_DEPT_UPDATE]: "编辑部门",
    [PERMISSIONS.SYSTEM_DEPT_DELETE]: "删除部门",
    [PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE]: "访问诊断",
    [PERMISSIONS.SYSTEM_ROLE_LIST]: "角色管理",
    [PERMISSIONS.SYSTEM_ROLE_CREATE]: "新增角色",
    [PERMISSIONS.SYSTEM_ROLE_UPDATE]: "编辑角色",
    [PERMISSIONS.SYSTEM_ROLE_DELETE]: "删除角色",
    [PERMISSIONS.SYSTEM_USER_LIST]: "用户管理",
    [PERMISSIONS.SYSTEM_USER_CREATE]: "新增用户",
    [PERMISSIONS.SYSTEM_USER_UPDATE]: "编辑用户",
    [PERMISSIONS.SYSTEM_USER_DELETE]: "删除用户",
    [PERMISSIONS.SYSTEM_USER_RESET_PASSWORD]: "重置密码",
    [PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS]: "管理服务用户 API Key",
    [PERMISSIONS.SYSTEM_USER_RESET_MFA]: "重置多因素认证",
    [PERMISSIONS.SYSTEM_USER_IMPERSONATE]: "模拟登录",
    [PERMISSIONS.SYSTEM_USER_VIEW_PHONE]: "查看明文手机号",
    [PERMISSIONS.SYSTEM_USER_EXPORT]: "导出用户",
    [PERMISSIONS.SYSTEM_USER_IMPORT]: "导入用户",
    [PERMISSIONS.SYSTEM_DICT_LIST]: "数据字典",
    [PERMISSIONS.SYSTEM_DICT_CREATE]: "新增字典",
    [PERMISSIONS.SYSTEM_DICT_UPDATE]: "编辑字典",
    [PERMISSIONS.SYSTEM_DICT_DELETE]: "删除字典",
    [PERMISSIONS.SYSTEM_DICT_REFRESH]: "刷新字典缓存",
    [PERMISSIONS.SYSTEM_CONFIG_LIST]: "系统参数",
    [PERMISSIONS.SYSTEM_CONFIG_CREATE]: "新增参数",
    [PERMISSIONS.SYSTEM_CONFIG_UPDATE]: "编辑参数",
    [PERMISSIONS.SYSTEM_CONFIG_DELETE]: "删除参数",
    [PERMISSIONS.SYSTEM_SETTING_READ]: "系统设置",
    [PERMISSIONS.SYSTEM_SETTING_UPDATE]: "修改系统设置",
    [PERMISSIONS.SYSTEM_NOTICE_LIST]: "通知公告",
    [PERMISSIONS.SYSTEM_NOTICE_CREATE]: "新增公告",
    [PERMISSIONS.SYSTEM_NOTICE_UPDATE]: "编辑公告",
    [PERMISSIONS.SYSTEM_NOTICE_DELETE]: "删除公告",
    [PERMISSIONS.SYSTEM_NOTICE_PUBLISH]: "发布与撤回公告",
    [PERMISSIONS.SYSTEM_FILE_LIST]: "文件管理",
    [PERMISSIONS.SYSTEM_FILE_UPLOAD]: "上传受控文件",
    [PERMISSIONS.SYSTEM_FILE_DOWNLOAD]: "下载受控文件",
    [PERMISSIONS.SYSTEM_FILE_DELETE]: "删除独立文件",
    [PERMISSIONS.SYSTEM_WEBHOOK_LIST]: "Webhook 订阅",
    [PERMISSIONS.SYSTEM_WEBHOOK_CREATE]: "新增 Webhook 订阅",
    [PERMISSIONS.SYSTEM_WEBHOOK_UPDATE]: "编辑与轮换 Webhook",
    [PERMISSIONS.SYSTEM_WEBHOOK_DELETE]: "删除 Webhook 订阅",
    [PERMISSIONS.SYSTEM_WEBHOOK_TEST]: "发送测试事件",
    [PERMISSIONS.SYSTEM_WEBHOOK_REPLAY]: "重放投递记录",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_READ]: "查看附件示例记录",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE]: "新建附件示例记录",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_UPDATE]: "编辑附件示例记录",
    [PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE]: "删除附件示例记录",
    [PERMISSIONS.AGENT]: "AI 智能体",
    [PERMISSIONS.AGENT_CODE_EXECUTE]: "运行沙箱代码",
    [PERMISSIONS.AGENT_CHAT]: "对话",
    [PERMISSIONS.AGENT_MODEL_LIST]: "模型管理",
    [PERMISSIONS.AGENT_MODEL_CREATE]: "新增模型",
    [PERMISSIONS.AGENT_MODEL_UPDATE]: "编辑模型与连接",
    [PERMISSIONS.AGENT_MODEL_DELETE]: "删除模型",
    [PERMISSIONS.AGENT_MODEL_PULL]: "下载 Ollama 模型",
    [PERMISSIONS.AGENT_MODEL_TEST]: "测试模型与连接",
    [PERMISSIONS.AGENT_KNOWLEDGE_LIST]: "知识库",
    [PERMISSIONS.AGENT_KNOWLEDGE_CREATE]: "创建知识库",
    [PERMISSIONS.AGENT_KNOWLEDGE_UPDATE]: "更新知识库",
    [PERMISSIONS.AGENT_KNOWLEDGE_DELETE]: "删除知识库",
    [PERMISSIONS.AGENT_DEFINITION_LIST]: "智能体",
    [PERMISSIONS.AGENT_DEFINITION_CREATE]: "创建智能体",
    [PERMISSIONS.AGENT_DEFINITION_UPDATE]: "更新智能体",
    [PERMISSIONS.AGENT_DEFINITION_DELETE]: "删除智能体",
    [PERMISSIONS.AGENT_SKILL_LIST]: "技能库",
    [PERMISSIONS.AGENT_SKILL_CREATE]: "新增技能",
    [PERMISSIONS.AGENT_SKILL_UPDATE]: "编辑技能",
    [PERMISSIONS.AGENT_SKILL_DELETE]: "删除技能",
    [PERMISSIONS.AGENT_MCP_LIST]: "MCP 服务",
    [PERMISSIONS.AGENT_MCP_CREATE]: "新增 MCP 工具源",
    [PERMISSIONS.AGENT_MCP_UPDATE]: "编辑 MCP 工具源",
    [PERMISSIONS.AGENT_MCP_DELETE]: "删除 MCP 工具源",
    [PERMISSIONS.AGENT_MCP_TEST]: "测试 MCP 工具源",
    [PERMISSIONS.AGENT_AUTOMATION_LIST]: "自动化",
    [PERMISSIONS.AGENT_AUTOMATION_CREATE]: "新建自动化",
    [PERMISSIONS.AGENT_AUTOMATION_UPDATE]: "编辑自动化",
    [PERMISSIONS.AGENT_AUTOMATION_DELETE]: "删除自动化",
    [PERMISSIONS.AGENT_AUTOMATION_RUN]: "运行自动化",
    [PERMISSIONS.AGENT_RUN_LIST]: "运行与审批",
    [PERMISSIONS.AGENT_RUN_EXPORT]: "导出运行证据",
    [PERMISSIONS.AGENT_SETTING_READ]: "智能体设置",
    [PERMISSIONS.AGENT_SETTING_UPDATE]: "修改智能体设置",
    [PERMISSIONS.AGENT_EVALUATION_LIST]: "查看离线评测集",
    [PERMISSIONS.AGENT_EVALUATION_CREATE]: "创建评测集",
    [PERMISSIONS.AGENT_EVALUATION_UPDATE]: "编辑评测集",
    [PERMISSIONS.AGENT_EVALUATION_DELETE]: "删除评测集",
    [PERMISSIONS.AGENT_EVALUATION_RUN]: "运行回归评测",
    [PERMISSIONS.AGENT_METERING_LIST]: "用量配额",
    [PERMISSIONS.AGENT_METERING_CREATE]: "新增 AI 配额",
    [PERMISSIONS.AGENT_METERING_UPDATE]: "编辑 AI 配额",
    [PERMISSIONS.AGENT_METERING_DELETE]: "删除 AI 配额",
    [PERMISSIONS.LOG]: "日志管理",
    [PERMISSIONS.LOG_AUDIT_LIST]: "操作日志",
    [PERMISSIONS.LOG_AUDIT_EXPORT]: "导出操作日志",
    [PERMISSIONS.LOG_LOGIN_LIST]: "登录日志",
    [PERMISSIONS.LOG_LOGIN_EXPORT]: "导出登录日志",
    [PERMISSIONS.MONITOR]: "系统监控",
    [PERMISSIONS.MONITOR_ONLINE_LIST]: "在线用户",
    [PERMISSIONS.MONITOR_ONLINE_REVOKE]: "强退会话",
    [PERMISSIONS.MONITOR_CACHE_LIST]: "缓存监控",
    [PERMISSIONS.MONITOR_CACHE_DELETE]: "清理缓存",
    [PERMISSIONS.MONITOR_SERVER_VIEW]: "服务监控",
    [PERMISSIONS.MONITOR_JOB_LIST]: "定时任务",
    [PERMISSIONS.MONITOR_JOB_CREATE]: "新增定时任务",
    [PERMISSIONS.MONITOR_JOB_UPDATE]: "编辑与启停定时任务",
    [PERMISSIONS.MONITOR_JOB_DELETE]: "删除定时任务",
    [PERMISSIONS.MONITOR_JOB_RUN]: "立即执行定时任务",
    [PERMISSIONS.MONITOR_JOB_LOG_LIST]: "任务日志",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW]: "系统诊断",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT]: "导出诊断快照",
    [PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT]: "触发对象存储巡检",
    [PERMISSIONS.MONITOR_QUEUE_LIST]: "队列监控",
    [PERMISSIONS.MONITOR_QUEUE_OPERATE]: "重试任务与暂停或恢复队列",
  } satisfies Record<PermissionCode, string>,
  auditModules: {
    "me:": "个人中心",
    "system:user:": "用户管理",
    "system:role:": "角色管理",
    "system:dept:": "部门管理",
    "system:dict:": "数据字典",
    "system:config:": "系统参数",
    "system:setting:": "系统设置",
    "system:notice:": "通知公告",
    "system:file:": "文件存储",
    "system:webhook:": "Webhook 订阅",
    "agent:": "AI 智能体",
    "example:attachment:": "附件示例",
    "system:export:": "数据导出",
    "system:session:": "会话切换",
    "monitor:online:": "在线用户",
    "monitor:cache:": "缓存监控",
    "monitor:job:": "定时任务",
    "monitor:diagnostics:": "系统诊断",
    "monitor:queue:": "队列监控",
  } satisfies Record<AuditActionModuleValue, string>,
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
    mfaReset: "管理员已重置您的多因素认证，当前会话已退出，请重新登录",
    banned: "您的用户已被管理员停用，当前会话已强制下线",
    bannedWithReason: "您的用户已被管理员停用（{reason}），当前会话已强制下线",
    deleted: "您的用户已被管理员删除，当前会话已强制下线",
    operatorRevoked: "模拟登录操作人的会话已被管理员强制下线，当前会话已终止",
  },
  settings: {
    groups: {
      general: "基础设置",
      branding: "品牌外观",
      security: "安全策略",
      retention: "数据留存",
      webhook: "Webhook 健康告警",
      limits: "容量与导出限制",
      agent: "对话与运行策略",
      agentMemory: "个人记忆策略",
      agentMedia: "附件与语音限额",
      agentGovernance: "自动化与评估治理",
    },
    fields: {
      logoUrl: {
        label: "站点 Logo",
        description: "用于登录页和工作台。填写 HTTPS 图片地址或站内路径。",
      },
      faviconUrl: {
        label: "浏览器标签图标",
        description: "填写 HTTPS 图片地址或站内路径。留空使用默认图标。",
      },
      loginSubtitle: {
        label: "登录页副标题",
        description: "显示在登录标题下方。留空使用系统文案。",
      },
      loginBackgroundUrl: {
        label: "登录背景图片",
        description: "填写 HTTPS 图片地址或站内路径。留空使用默认背景。",
      },
      footerCopyright: {
        label: "页脚版权",
        description: "显示在登录页和工作台页脚。",
      },
      primaryColor: {
        label: "主题主色",
        description: "用于主要按钮、导航选中态和焦点指示。",
        options: { default: "默认", blue: "蓝色", emerald: "翠绿" },
      },
      radiusPreset: {
        label: "圆角预设",
        description: "调整控件、面板和弹窗的圆角。",
        options: { default: "默认", compact: "紧凑", rounded: "圆润" },
      },
      exportRetentionDays: {
        label: "导出文件保留天数",
        description: "异步导出文件在对象存储中的保留天数。请输入 1 至 365 之间的整数。",
      },
      alertWindowMinutes: {
        label: "统计窗口（分钟）",
        description: "统计最近这段时间内结束的正式投递。",
      },
      alertFailureRateThreshold: {
        label: "失败率阈值（%）",
        description: "死信占比超过此值时触发告警。",
      },
      alertMinDeliveries: {
        label: "最小投递样本数",
        description: "窗口内达到此投递数才判断是否告警。",
      },
      alertCooldownMinutes: {
        label: "告警冷却时间（分钟）",
        description: "同一订阅两次告警之间的最短间隔。",
      },
      exportMaxRows: {
        label: "单次导出最大行数",
        description: "限制单次同步或异步导出允许的最大数据行数。设为 0 表示不限制。",
      },
      storageMaxBytes: {
        label: "受控文件存储容量上限（字节）",
        description: "限制系统受控文件的总占用空间。设为 0 表示不限制。",
      },
      allowSessionModelOverride: {
        label: "允许会话内切换模型与推理强度",
        description:
          "启用后，用户可在对话工作台和 AI 副驾驶中临时选择已启用的对话模型与支持的推理强度。",
      },
      agentChatEnabled: {
        label: "启用对话服务",
        description:
          "关闭后将暂停新对话请求并返回服务不可用提示，不影响管理员调整智能体配置与模型。",
      },
      agentStopAfterWrite: {
        label: "写操作后默认停止本轮",
        description:
          "启用后，审批通过并执行写操作工具后立即结束本轮生成，避免模型继续自动触发额外写入。",
      },
      agentRunDeadlineSeconds: {
        label: "单次对话运行超时（秒）",
        description:
          "单轮对话允许的最长执行时间，范围 30 至 1800 秒。超时后自动中止运行并释放会话锁。",
      },
      agentApprovalTimeoutMinutes: {
        label: "对话审批过期时间（分钟）",
        description:
          "普通对话中待确认写操作的有效等待时长，范围 5 至 10080 分钟。过期后自动取消执行。",
      },
      agentApprovalNotifyDelaySeconds: {
        label: "在线审批延迟提醒（秒）",
        description:
          "在线对话触发审批后延迟发送离线提醒的等待秒数，范围 0 至 300 秒，避免用户当场确认时重复打扰。",
      },
      agentMaxVisibleSkills: {
        label: "单次对话可见技能上限",
        description: "每轮对话最多向模型展示的可用技能数量，范围 1 至 50，用于控制提示词开销。",
      },
      agentToolCacheTtlSeconds: {
        label: "只读工具缓存时长（秒）",
        description:
          "相同用户与参数下缓存只读工具结果的秒数，范围 0 至 300。设为 0 时关闭工具结果缓存。",
      },
      agentDefaultContextWindow: {
        label: "未登记模型默认上下文窗口",
        description:
          "当模型未单独配置上下文窗口且不在内置目录中时使用的默认 Token 上限，范围 4096 至 1048576。",
      },
      agentCompactionTriggerPercent: {
        label: "上下文自动压缩触发比例（%）",
        description: "历史对话估算占用达到可用上下文窗口的该百分比时触发摘要压缩，范围 50 至 95。",
      },
      agentCompactionTimeoutSeconds: {
        label: "上下文摘要生成超时（秒）",
        description:
          "生成历史摘要的最大等待时间，范围 5 至 120 秒。超时时自动降级为按时间裁剪旧消息。",
      },
      agentMemoryRecallTopK: {
        label: "每次召回记忆条数",
        description: "每轮对话最多注入模型上下文的个人记忆条目数，范围 1 至 20。",
      },
      agentMemoryMinScorePercent: {
        label: "记忆召回最低相关度（%）",
        description:
          "综合向量、词法、时效与重要度后的最低召回分数线，范围 0 至 95。数值越高召回越严格。",
      },
      agentMemoryRecencyHalfLifeDays: {
        label: "记忆时效衰减半衰期（天）",
        description: "记忆新鲜度得分衰减至一半所需的天数，范围 1 至 365。数值越小越偏重近期记忆。",
      },
      agentMemoryMaxExtractPerTurn: {
        label: "单轮最多抽取记忆条数",
        description: "单条用户消息最多提取的新增或变更记忆条数，范围 1 至 10。",
      },
      agentMemoryMaxItemsPerOwner: {
        label: "单用户记忆总量上限",
        description:
          "单个用户维度最多保留的个人记忆条数，范围 0 至 2000。超出时优先淘汰低重要度旧条目；设为 0 表示不限制。",
      },
      agentAttachmentMaxFiles: {
        label: "单条消息最大附件数",
        description: "单条对话消息最多附加的文件数量，范围 1 至 10。",
      },
      agentAttachmentMaxPdfPages: {
        label: "PDF 最大页数上限",
        description: "对话附件允许解析的最大 PDF 页数，范围 1 至 1000。",
      },
      agentAttachmentMaxAudioSeconds: {
        label: "音频附件最大时长（秒）",
        description: "对话音频附件允许解析与转写的最长时长，范围 30 至 3600 秒。",
      },
      agentAttachmentInlineCharacters: {
        label: "文档内联字符预算",
        description:
          "直接内联到模型上下文中的文档字符预算上限，范围 2000 至 64000。超出时转为目录按需读取。",
      },
      agentAttachmentReadTurnCharacters: {
        label: "单轮读取附件字符上限",
        description: "单轮对话通过附件读取工具累计提取的字符上限，范围 4000 至 64000。",
      },
      agentDictationMaxSizeMb: {
        label: "语音听写文件大小上限（MiB）",
        description: "单次语音听写上传音频的最大体积，范围 1 至 20 MiB。",
      },
      agentDictationMaxDurationSeconds: {
        label: "语音听写最大时长（秒）",
        description: "单次语音听写允许的最长录音时长，范围 10 至 600 秒。",
      },
      agentAutomationMaxPerUser: {
        label: "单用户自动化任务上限",
        description: "每位用户最多可创建的个人自动化规则数量，范围 1 至 500。",
      },
      agentAutomationMaxConsecutiveFailures: {
        label: "连续失败自动暂停阈值",
        description: "自动化规则连续执行失败达到此次数后自动暂停并通知创建者，范围 1 至 50。",
      },
      agentAutomationDefaultTimeoutSeconds: {
        label: "自动化默认执行超时（秒）",
        description: "新建自动化任务时的默认单次执行超时时间，范围 10 至 1800 秒。",
      },
      agentAutomationDefaultApprovalTimeoutMinutes: {
        label: "自动化默认审批超时（分钟）",
        description: "新建自动化任务时的默认审批有效时长，范围 1 至 10080 分钟。",
      },
      agentEvaluationJudgeTimeoutSeconds: {
        label: "自动评估单次超时（秒）",
        description: "评估模型对单条回复打分的最大等待时间，范围 5 至 120 秒。",
      },
      agentEvaluationJudgeMaxChars: {
        label: "评估输入输出截断字符数",
        description: "送入评估模型前对用户提问与助手回复各自保留的最大字符数，范围 512 至 16384。",
      },
      agentEvaluationPassThresholdPercent: {
        label: "自动评估通过分数线（%）",
        description: "自动评估得分判定为通过的最低百分比阈值，范围 1 至 100。",
      },
      agentEvaluationExtraCriteria: {
        label: "补充评估准则",
        description:
          "追加到自动评估相关性判定的业务准则（最多 2000 字），不影响系统内置的防注入与安全评估规则。",
      },
      agentMeteringEnforcementMode: {
        label: "AI 计量与配额执行模式",
        description:
          "控制 AI 配额拦截与用量记录行为：强制拦截按配额限制调用；仅观察记录用量但不拦截；关闭则暂停计量。",
        options: {
          off: "关闭",
          observe: "仅观察",
          enforce: "强制拦截",
        },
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
      agentRunsRetentionDays: {
        label: "智能体运行记录保留天数",
        description:
          "已结束的智能体运行与审批记录保留天数（0 至 3650）。0 表示永久保留，运行中记录不会被清理。",
      },
      agentEvaluationsRetentionDays: {
        label: "智能体评估记录保留天数",
        description: "质量评估与用户反馈评分明细的保留天数（0 至 3650）。0 表示永久保留。",
      },
      agentArchivedThreadsRetentionDays: {
        label: "已归档对话保留天数",
        description:
          "已归档且无运行中任务的对话记录保留天数（0 至 3650）。0 表示永久保留，活跃对话不受影响。",
      },
      logColdArchiveEnabled: {
        label: "日志删除前冷归档",
        description:
          "启用后，定时日志清理任务会在删除到期的操作日志与登录日志前，将其压缩归档至私有对象存储。",
      },
      logColdArchivePrefix: {
        label: "日志冷归档对象前缀",
        description: "对象存储中保存日志归档文件的目录前缀（例如 archives/logs）。",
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
      mfaPolicy: {
        label: "多因素认证策略",
        description:
          "关闭后用户无法使用多因素认证；可选时由用户自行绑定；强制时未绑定的用户登录后只能完成绑定或退出。",
        options: {
          off: "关闭",
          optional: "可选",
          required_all: "全员强制",
          required_roles: "按角色强制",
        },
      },
      mfaRequiredRoles: {
        label: "强制多因素认证的角色",
        description: "策略为「按角色强制」时生效。填写角色编码，多个编码以英文逗号分隔。",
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
