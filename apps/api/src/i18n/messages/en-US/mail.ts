export default {
  notification: {
    severity: { info: "Info", warning: "Warning", error: "Error", critical: "Critical" },
    open: "View details",
    preferences: "Manage notification preferences",
  },
  resetSubject: "Reset your {siteName} password",
  resetBody:
    "Open this link to set a new password:\n\n{url}\n\nThe link expires at {expiresAt} ({timezone}) and can only be used once. If you did not request a password reset, you can ignore this email.",
  truncated: "\n... (truncated; see the job log for the full stack)",
  jobSubject: "[Scheduled job failed] {name} (#{id})",
  jobIntro: "The scheduled job failed after all retry attempts. Review the details below.",
  jobId: "- Job: #{id} ({name} / Group: {group})",
  handler: "- Handler: {key}",
  trigger: "- Trigger: {trigger}",
  attempts: "- Attempts: {made}/{max}",
  failureTime: "- Failed at: {time} ({timezone})",
  logId: "- Log ID: {id}",
  errorSummary: "Error summary (redacted):",
  stack: "Stack excerpt (redacted):",
  manual: "Manual",
  scheduled: "Scheduled",
};
