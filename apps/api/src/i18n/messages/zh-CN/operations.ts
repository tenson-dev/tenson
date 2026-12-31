export default {
  chatFileRestriction: {
    PROBE_PENDING: "检查后可选择",
    PROBE_FAILED: "检查失败，请重试",
    NO_TEXT_LAYER: "PDF 没有可提取的文字，当前模型无法读取这些页面",
    PAGE_LIMIT: "PDF 超过 500 页",
    CHARACTER_LIMIT: "PDF 文字量超过处理上限",
    INVALID_DOCUMENT: "PDF 已损坏、受密码保护或格式不符",
    PIXEL_LIMIT: "图片超过 4000 万像素",
    INVALID_MEDIA: "音视频损坏或格式不符。",
    NO_AUDIO_TRACK: "没有可读取的音轨。",
    DURATION_LIMIT: "音视频时长不能超过 10 分钟。",
    TRANSCRIPTION_UNAVAILABLE: "尚未配置可用的转写模型，暂时无法发送音视频。",
    INVALID_IMAGE: "图片损坏或格式不符",
    MODEL_UNSUPPORTED: "当前模型无法读取此文件",
    SCAN_PENDING: "正在扫描文件",
    UNSUPPORTED_FORMAT: "当前对话不支持此文件格式",
    SIZE_LIMIT: "文件超过当前对话的大小限制",
  },
  knowledge: { name: "知识库", document: "文档" },
  attachmentExample: { name: "附件示例", body: "正文", supplements: "补充材料" },
  runReport: {
    title: "运行证据",
    count: "共 {count} 次运行",
    auth: "授权快照",
    tools: "工具调用",
    cached: "命中缓存",
    sources: "知识库引用",
    masked: "[REDACTED] 无权查看此摘录。",
    approvals: "人工审批",
    diff: "参数差异（− 原始，+ 编辑后）",
  },
  agentThreadExport: {
    untitled: "未命名对话",
    exportedAt: "导出时间",
    updatedAt: "最近更新",
    timeZone: "时区",
    empty: "_暂无可导出的对话内容。_",
    roleUser: "用户",
    roleAssistant: "助手",
    attachmentsHeading: "附件：",
    attachmentUnavailable: "附件不可用或已无权访问",
    sourcesHeading: "来源与产物：",
    exportSummary: "导出文件：{fileName}（{totalRows} 行）",
    sourceDocument: "文档来源：文件 #{fileIndex}（{positions}）",
    sourceDocumentStatus: "文档来源：文件 #{fileIndex}（{status}）",
    sourceSheet: "工作表 #{sheet}",
  },
  domainEvents: {
    agent: {
      definition: {
        published: { label: "智能体定义已发布", description: "新版本已生效。" },
        rolled_back: { label: "智能体定义已回滚", description: "已将历史配置发布为新版本。" },
      },
    },
    groups: { agent: "智能体", user: "用户", role: "角色", department: "部门", notice: "通知公告" },
    user: {
      created: { label: "用户已创建", description: "创建了用户或服务用户。" },
      updated: { label: "用户已更新", description: "用户资料已修改。" },
      status_changed: { label: "用户状态已变更", description: "用户已启用或停用。" },
      deleted: { label: "用户已删除", description: "用户已从系统中删除。" },
    },
    role: {
      created: { label: "角色已创建", description: "新增了可分配的角色。" },
      updated: { label: "角色已更新", description: "角色配置已修改。" },
      deleted: { label: "角色已删除", description: "角色已从系统中删除。" },
    },
    department: {
      created: { label: "部门已创建", description: "组织树中新增了部门。" },
      updated: { label: "部门已更新", description: "部门资料或上级部门已变更。" },
      deleted: { label: "部门已删除", description: "部门已从组织树移除。" },
    },
    notice: { published: { label: "通知已发布", description: "管理员发布了一条通知。" } },
  },
  securityCritical: { title: "重要安全通知", description: "涉及账户安全或合规要求的紧急事项。" },
  notificationChannels: { email: "邮件", inApp: "站内通知" },
  jobFailureAlert: { title: "定时任务失败", description: "定时任务最终失败时通知我。" },
  exportResult: {
    failedLabel: "导出失败",
    failedTitle: "导出任务「{fileName}」失败",
    failedBody: "请在「我的导出记录」中查看失败原因。",
    title: "导出结果",
    description: "导出任务完成或失败时通知我。",
    completedLabel: "导出完成",
    completedTitle: "导出任务「{fileName}」已完成",
    completedBody: "请在文件到期前前往「我的导出记录」下载。",
  },
  webhookAlert: {
    description: "出站 Webhook 的投递失败率超过设置的阈值。",
    title: "Webhook 健康告警",
    body: "订阅「{name}」在最近 {minutes} 分钟内有 {total} 条投递结束，其中 {failed} 条进入死信，失败率超过 {threshold}%。",
  },
  cacheNamespaces: {
    notificationCooldown: { label: "通知冷却", description: "按主题与去重键限制重复通知。" },
    agent: { label: "对话", description: "受保护的对话锁和生成中的回复。" },
    metering: { label: "用量配额", description: "受保护的用量计数与请求时间窗口。" },
    authz: {
      label: "权限快照",
      description: "用户 RBAC 权限码与五级 Data Scope 快照缓存",
    },
    dict: {
      label: "数据字典",
      description: "启用状态的字典项按字典编码缓存",
    },
    config: {
      label: "系统参数",
      description: "运行期全局系统参数缓存（敏感键自动脱敏）",
    },
    rateLimit: {
      label: "接口限流",
      description: "API 分级限流固定窗口计数器",
    },
    idempotency: {
      label: "幂等防重",
      description: "写接口 Idempotency-Key 锁与响应快照（敏感字段自动脱敏）",
    },
    bull: {
      label: "作业调度队列",
      description: "BullMQ 定时任务与异步作业队列元数据（只读受保护，禁止经缓存监控清理）",
    },
    storageInspection: {
      label: "对象存储巡检锁",
      description: "防止多个节点同时巡检共享存储桶（只读）",
    },
    jobLock: {
      label: "定时任务互斥锁",
      description: "Scheduled Job 单任务分布式防重入锁（只读受保护）",
    },
    serverNodes: {
      label: "服务器节点心跳",
      description: "API 与 Worker 节点监控快照（只读，内容自动脱敏）",
    },
    mcpOAuthState: { label: "MCP 授权", description: "等待确认的个人 MCP 授权请求" },
    ssoState: { label: "单点登录请求", description: "等待完成的单点登录请求" },
    sseReplay: {
      label: "实时事件补发缓冲",
      description: "SSE 断线重连 Last-Event-ID 有界事件缓冲（只读受保护，自动脱敏）",
    },
  },
  automations: {
    agentEmailUnavailable: "邮件未配置，未发送摘要",
    agentEmailFailed: "邮件投递失败",

    agentQuota: "你的 AI 配额已用尽",
    approvalTitle: "待审批 · {tool}",
    approvalBody: "智能体请求执行「{tool}」，请在 {time} 前前往审批收件箱处理：{link}",
    accessLost: "用户权限或智能体已不可用，自动化已暂停",
    failureLimit: "已连续失败 5 次，自动化已暂停",
    agentFailed: "智能体运行失败",
    agentCompleted: "智能体运行完成",
    agentNoticeFailed: "站内通知投递失败",
  },
  jobLogs: {
    expiredApprovals: "已取消 {count} 条过期审批",
    usageRollup: "已汇总 {count} 条用量记录",
    timedOut: "定时任务执行超时（超过 {milliseconds} ms）",
    staleRecovered: "检测到执行节点异常中断，已自动回收超期滞留的运行中任务日志",
    exportCleanup: {
      preview:
        "[dryRun] 过期清理试运行完成（保留期 {days} 天，来源={source}）。扫描到过期导出任务 {scannedExportJobCount} 条、扫描文件 {scannedFileCount} 个、跳过 {skippedFileCount} 个、待清理文件对象 {eligibleFileCount} 个（未删除对象或修改状态）",
      completed:
        "过期导出与临时文件清理结果（保留期 {days} 天，来源={source}，dryRun=false）：扫描导出任务 {scannedExportJobCount} 条、扫描文件 {scannedFileCount} 个、删除存储对象 {deletedObjectCount} 个、标记任务过期 {updatedExportJobCount} 条、标记文件已清理 {updatedFileCount} 条、跳过 {skippedFileCount} 个、失败 {failedFileCount} 个",
      timeoutProgress:
        "截至超时已确认：扫描导出任务 {scannedExportJobCount} 条、扫描文件 {scannedFileCount} 个、删除存储对象 {deletedObjectCount} 个、标记任务过期 {updatedExportJobCount} 条、标记文件已清理 {updatedFileCount} 条、跳过 {skippedFileCount} 个、失败 {failedFileCount} 个。已开始的操作可能在超时后完成。",
    },
    logCleanup: {
      audit: "操作审计日志",
      login: "登录日志",
      job: "任务日志",
      unknownRetention: "留存期未确定",
      pending: "未处理",
      processing: "处理中",
      skipped: "已跳过",
      processed: "已处理",
      keepForever: "永久保留，已跳过",
      invalidRetention: "配置 {key} 非法（来源=config）",
      retention: "保留期 {days} 天（来源={source}）",
      tableSummary: "{label}：{policy}，扫描 {scanned} 条，删除 {deleted} 条，{outcome}",
      tableSummaryArchived:
        "{label}：{policy}，扫描 {scanned} 条，归档 {archived} 条（{files} 个文件），删除 {deleted} 条，{outcome}",
      archiveStorageUnconfigured: "已启用日志冷归档但未配置对象存储，已跳过删除以防数据丢失",
      truncated: "已达到本轮单表删除上限（truncated: true）",
      tableFailed: "处理失败：{error}",
      timeoutProgress: "截至超时已确认的分表进度。已开始的短语句可能在超时后完成。",
      failed: "日志留存清理失败",
      completed: "日志留存清理完成",
    },
    authCleanup: {
      completed: "过期认证记录清理完成",
      timeoutProgress: "截至超时已确认的分表进度。已开始的短语句可能在超时后完成。",
      sessions: "会话",
      resetTokens: "密码重置令牌",
      mfaChallenges: "MFA 认证挑战",
      pending: "{label}：待清理 {count} 条",
      deleted: "{label}：删除 {count} 条",
    },
    agentHistoryCleanup:
      "AI 历史数据清理完成：删除运行记录 {runs} 条、评测记录 {evaluations} 条、已归档对话 {threads} 条",
    agentHistoryCleanupDryRun:
      "[dryRun] AI 历史数据清理预览：待清理运行记录 {runs} 条、评测记录 {evaluations} 条、已归档对话 {threads} 条",
  },
  jobHandlers: {
    usageRollup: {
      name: "按日汇总用量",
      description: "按 UTC 自然日汇总新增用量。",
      payloadHint: "无需参数。",
    },
    systemHealthCheck: {
      name: "系统健康巡检",
      description: "检查 PostgreSQL 与 Redis 连通性并输出巡检摘要，适合周期性探活与调度验证",
      payloadHint: "使用 includeDatabase 和 includeRedis 选择要检查的依赖。",
    },
    cleanupExpiredExports: {
      name: "清理过期导出与临时文件",
      description:
        "清理过期的异步导出产物、导入错误报告和超期未确认的上传文件。使用 sys.export.retentionDays 或指定 retentionDays。",
      payloadHint: "将 dryRun 设为 true 进行试运行。可选 retentionDays 覆盖系统参数。",
    },
    cleanupExpiredLogs: {
      name: "清理过期日志",
      description: "按留存天数分批清理过期的操作审计日志、登录日志和终态任务日志",
      payloadHint:
        "将 dryRun 设为 true 进行试运行。可选 auditRetentionDays、loginRetentionDays、jobRetentionDays、batchSize 和 maxDeletePerTable。",
    },
    cleanupExpiredApprovals: {
      name: "取消过期审批",
      description: "取消过期的写操作审批，终止挂起的运行并记录审计日志。",
      payloadHint: "无需参数。",
    },
    cleanupExpiredAuthRecords: {
      name: "清理过期认证记录",
      description: "分批清理过期的会话和密码重置令牌。",
      payloadHint: "将 dryRun 设为 true 预览待清理数量。可选 batchSize 和 maxDeletePerTable。",
    },
    cleanupExpiredAgentHistory: {
      name: "清理过期 AI 历史数据",
      description:
        "按留存天数分批清理过期的终态 Agent Run、评测记录以及长期归档对话（跳过运行中或待审批对话）。",
      payloadHint:
        "将 dryRun 设为 true 预览待清理数量。可选 runsRetentionDays、evaluationsRetentionDays、archivedThreadsRetentionDays、batchSize 和 maxDeletePerTable。",
    },
  },
};
