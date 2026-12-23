---
name: dept-audit-export
description: Use for Department compliance checks or Excel exports of Users banned in the last seven days (按部门合规规范查近 7 天已封禁用户并导出 Excel / 過去7日間に利用停止となったユーザーの部門別監査).
---

Use the requester's Department and descendants by default. If they specify a Department ID, use that ID for both calls. Ask for the ID if only a different Department's name is given. Never broaden the search on an empty result.

1. Discover `countBannedUsers` and, only for an explicit export request, `exportBannedUsers`. Call `countBannedUsers` with the chosen scope. It counts current bans that started within the last 168 hours, not User creation or unrelated edits. Earlier bans without a recorded start time are excluded; mention this limitation.
2. Report only the count and period, in the requester's language. If there are no matches, stop. Do not list personal details. For a requested independent interpretation, ask `reviewDepartmentAudit` to summarize the aggregate only.
3. For an explicit Excel request, call `exportBannedUsers` once with the same scope. If accepted, explain that the workbook is being prepared and will be available in the conversation. Never invent a link or claim completion. If refused, explain the reason without retrying or splitting the export.
