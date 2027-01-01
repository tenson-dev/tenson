export default {
  notification: {
    severity: { info: "消息", warning: "警告", error: "错误", critical: "严重" },
    open: "查看详情",
    preferences: "管理通知偏好",
  },
  resetSubject: "{siteName} 密码重置",
  resetBody:
    "请打开以下链接设置新密码：\n\n{url}\n\n链接在 {expiresAt}（{timezone}）过期，只能使用一次。如果您没有申请重置，可以忽略此邮件。",
  truncated: "\n... (已截断，完整堆栈请查看任务日志)",
  jobSubject: "[Scheduled Job 最终失败告警] {name} (#{id})",
  jobIntro: "定时任务在耗尽全部重试次数后最终失败，请及时排查：",
  jobId: "- 任务标识：#{id}（{name} / 分组：{group}）",
  handler: "- 处理器：{key}",
  trigger: "- 触发方式：{trigger}",
  attempts: "- 重试进度：{made}/{max}",
  failureTime: "- 失败时间：{time}（{timezone}）",
  logId: "- 日志编号：{id}",
  errorSummary: "错误摘要（已脱敏）：",
  stack: "堆栈节选（已脱敏）：",
  manual: "手动",
  scheduled: "定时",
};
