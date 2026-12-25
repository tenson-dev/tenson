# File source determines retention after the last reference

An unused product manual uploaded for future reuse and a draft abandoned in a form can both have zero **Attachment References**. We preserve the source accepted at upload and use it to decide when a **File** becomes eligible for cleanup. Linking or unlinking a **File** never changes its source.

## Considered Options

- Deleting every unreferenced **File** would discard confirmed **Standalone Files** and historical originals that predate attachment tracking. Keeping every confirmed upload indefinitely would retain abandoned drafts.
- Deleting an object during a business edit would make database rollback insufficient. If the edit failed, the restored reference could point to a missing object. Deferred deletion costs a period of extra storage and allows retries after storage failures.

## Consequences

- Direct uploads have a confirmation deadline. A [released](0030-upload-validation-and-scan.md) **Business Attachment** keeps its original temporary deadline until a [record transaction](0015-polymorphic-attachment-references.md) saves its first reference and clears the deadline. Removing the last business reference also removes dependent chat references and sets the deadline to the time of removal in the same transaction. This rule applies only to **Business Attachments**.
- A **File** uploaded directly in chat (`agent_attachment`) expires 24 hours after upload authorization unless a message commits its first reference. The last chat reference can belong to a different thread. Removing it makes that original eligible for cleanup.
- A released **Standalone File** has no automatic expiry. It remains reusable whether it has many references or none. Only an [authorized deletion](0017-file-and-record-authorization.md) with zero references puts it into pending cleanup.
- **File Association Status** is linked or unlinked, based on all **Attachment References**. **Pending Cleanup** is internal. Deletion or expiry immediately removes the file from lists, counts, details and selection, and stops new preview and download links. The object may still exist after the API accepts a deletion request. An existing link can continue to work until it expires or the object is removed.
- The [storage service](../../apps/api/src/modules/storage/service.ts) coordinates saves, deletion and cleanup with file locks. The **Scheduled Job** rechecks eligibility and all references under lock and commits **Pending Cleanup** before contacting storage. It marks only confirmed removals or confirmed absences as cleaned. Failed items remain eligible for a later run.

[Excel workbooks](0014-module-authorization-for-excel-files.md) have separate retention rules. An export retention setting cannot shorten or extend an attachment's lifetime.
