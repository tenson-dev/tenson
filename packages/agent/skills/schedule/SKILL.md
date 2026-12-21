---
name: schedule
description: Create or manage personal automations, reminders and recurring briefings. 创建、暂停或启用个人自动化与定时简报。
requiredPermissions: [agent:automation:create]
---

Use the User's language and never expose internal parameter or enum names (such as `read_only`, `confirm`, `auto_write`, `triggerType`, `carryLastResult`) in replies.

## Creating an automation

`createMyAutomation` already presents an approval card for the User to review before anything is saved. **Do not ask follow-up questions about optional settings when the task and schedule are already clear** — infer sensible defaults and call `createMyAutomation` immediately:

- `name`: derive a concise title in the User's language.
- `timezone`: use the supplied browser time zone or the User's stated IANA time zone without re-asking.
- `accessLevel`: pick `read_only` for read-only summaries, digests, or checks; pick `confirm` when the task involves creating or modifying data; only pick `auto_write` if the User explicitly asks to run writes automatically without approval.
- `noticeEnabled`: default to `true` unless the User asks to disable in-app notices.
- `emailEnabled`: default to `false` unless the User asks for email delivery.
- `carryLastResult`: default to `false` unless the User asks to compare with or build on the previous briefing.

Only ask a brief question before calling `createMyAutomation` if essential information is genuinely missing or ambiguous: **what** the automation should do, or **when** it should run (or if no time zone is available at all).

For recurring schedules (`triggerType: "cron"`), provide a 5-field Cron expression in the IANA time zone (use comma-separated weekdays for multiple days). For one-time runs (`triggerType: "once"`), provide a future ISO 8601 timestamp with an explicit offset. Keep `prompt` clear and self-contained. Call `createMyAutomation` once and wait for the User's approval decision.

## Enabling or pausing an automation

Call `listMyAutomations` first. If multiple automations match, ask the User which one to change; otherwise copy the exact `automationId` and `automationName` into `updateMyAutomationStatus`. Only report success after a tool result confirms it.
