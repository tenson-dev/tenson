# Business modules authorize access to stored Excel files

An **Export Artifact** can contain data from many records, and an **Import Error Report** can contain values from rows that were never saved. Neither has a business record whose attachment permissions can establish access. We share private storage with attachments and require the originating module to authorize every new download link.

## Considered Options

- Accepting a general file **Permission** as sufficient would let the owner bypass a revoked import or export **Permission**. Requiring both permissions would exclude operators who can perform the business action but lack file management access.
- Reapplying today's **Data Scope** to a completed workbook would require retaining row identities and rebuilding or withholding historical files. Rebuilding from live data could change the result of an already completed **Export Job**.

## Consequences

- Each time an **Export Job** runs, the worker checks that the requesting **User** is active and still has the module's export **Permission**. It reads records within the current **Data Scope** using the [Export Definition](0013-module-defined-excel-imports-and-exports.md) and preserves the request's [Locale and Time Zone](0009-user-timezone-preferences-and-cron-utc-boundary.md). The file becomes ready and the job completes in one transaction before notification.
- The export center and completion notification use the same authorization check. Only the owner with the module's current export **Permission** can obtain a new link. The job must be complete, its file ready and both unexpired.
- If a **User** changes **Department** and retains export **Permission**, a narrower **Data Scope** affects future exports but leaves existing workbooks available until expiry. Revoking the **Permission** prevents new links. An issued link can remain valid until it expires.
- The server records the source module when it publishes an **Import Error Report**. Only the owner with that module's current import **Permission** may obtain a link to a ready, unexpired report. A missing or mismatched source blocks signing, including for legacy reports.
- During **Impersonation**, the target **User** owns any **Export Job**, **Export Artifact** or **Import Error Report** created on their behalf. The **Audit Log** identifies the acting administrator.
- Both file types are excluded from ordinary file listings, details, attachment selection and binding. The [storage service](../../apps/api/src/modules/storage/service.ts) rejects generic download requests for either type. Business downloads require no additional file management **Permission**.
