export default {
  title: "My exports",
  titleActive: "My exports ({count, plural, one {# job in progress} other {# jobs in progress}})",
  activeCount: "{count, number} in progress",
  refresh: "Refresh exports",
  description: "Background exports you started appear here. Download the files before they expire.",
  loadFailed: "Could not load exports",
  empty:
    "No background exports yet. Exports with more than {count, number} rows run in the background and appear here.",
  pagination: "Page {page, number} of {totalPages, number}",
  previous: "Previous",
  next: "Next",
  rowCount: "{type} · {count, plural, one {# row} other {# rows}}",
  createdAt: "Created {date}",
  expiresIn: "Expires: {countdown}",
  users: "User list",
  selectionLimit:
    "You can export up to {maxSelectedIds, number} selected records at a time. Select fewer records and try again.",
  selectionChanged: "The selected records have changed. Select them again before exporting.",
  invalidRequest: "Check your export options and try again",
  forbidden: "You do not have permission to export",
  pending: "Queued",
  processing: "Generating",
  completed: "Completed",
  failed: "Failed",
  expired: "Expired",
  expiringSoon: "Expiring soon",
  remainingDaysHours:
    "{days, plural, one {# day} other {# days}} {hours, plural, one {# hour} other {# hours}} left",
  remainingDays: "{days, plural, one {# day} other {# days}} left",
  remainingHoursMinutes:
    "{hours, plural, one {# hour} other {# hours}} {minutes, plural, one {# minute} other {# minutes}} left",
  remainingHours: "{hours, plural, one {# hour} other {# hours}} left",
  remainingMinutes: "{minutes, plural, one {# minute} other {# minutes}} left",
  queuedWithCount:
    "This export has about {count, number} rows and will run in the background. We’ll notify you when it’s ready. You can also find it under My exports.",
  completedNotification: "Export “{fileName}” is ready",
};
