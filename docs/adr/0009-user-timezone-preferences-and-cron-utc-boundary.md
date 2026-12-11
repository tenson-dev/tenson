# User Time Zone preferences with strict Scheduled Job UTC separation

We store an optional IANA **Time Zone** preference per **User** (`sys_users.timezone`, nullable to mean "follow client device") mirrored in an `admin-timezone` cookie and forwarded via `X-Timezone`, and apply it consistently across timestamp rendering, calendar-day filter boundaries (`@date-fns/tz`), and **Export Job** / synchronous Excel output while keeping **Scheduled Job** Cron execution strictly on `UTC`. This prevents SSR hydration mismatches and off-by-one-day filter bugs across time zones without allowing an individual operator's viewing preference to shift shared background schedules.

## Considered Options

- **Deployment-only fixed time zone (`Asia/Shanghai`)**: Simpler, but forces overseas **Users** to mentally convert timestamps, date-range filters, and exported spreadsheets.
- **Non-nullable `sys_users.timezone` defaulted at creation**: Forces every **User** to update settings manually when traveling or working from another region instead of following the browser automatically by default.
- **Run **Scheduled Job** Cron triggers in the creator's or viewer's `sys_users.timezone`**: Creates silent schedule drift when operators in different regions edit the same job.

## Consequences

- **Resolution & Impersonation isolation**: Server resolution follows `X-Timezone` > fixed `admin-timezone` Cookie > non-impersonated `sys_users.timezone` > device Time Zone in the `browser:` Cookie > global default **Time Zone** **System Setting** (`sys.i18n.defaultTimezone`, per ADR-0012, replacing `APP_DEFAULT_TIMEZONE`) > `Asia/Shanghai`. First-visit SSR without a cookie renders the resolved default **Time Zone**, and the client syncs its detected IANA zone when no explicit fixed preference applies (including unauthenticated first visits and authenticated **Users** whose `sys_users.timezone` is `null`). During **Impersonation**, the acting operator's **Time Zone** stays active and never mutates the target **User**'s `sys_users.timezone`.
- **DST-safe boundaries & Excel snapshots**: `apps/admin` uses `@date-fns/tz` (`TZDate`) on top of the existing `date-fns` v4 stack so day-range queries (`startOfDay` / `endOfDay`) match displayed dates across DST transitions; **Export Job** payloads capture the triggering `(locale, timezone)` at enqueue time.
- **Cron presentation vs execution**: `apps/api` continues evaluating Cron expressions in `UTC` (`DEFAULT_JOB_TIMEZONE`); `apps/admin` clearly labels the `UTC` schedule basis while formatting `nextRuns` previews and **Job Log** timestamps in the active **Time Zone**.
- **System ops alerts**: Background **Scheduled Job** failure alert emails without a triggering user request use the global default **Locale** and **Time Zone** **System Settings** (falling back to `zh-CN` and `Asia/Shanghai` per ADR-0012).
