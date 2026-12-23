# Business modules commit attachment references with their records

A contract can use a **File** as its main document while another record uses the same original as supporting material. We store each **Attachment Reference** in one shared table and let the business module commit changes to its **Attachment Fields** in the record's own transaction. This lets file management find every use of an original while the module controls which records a **User** can change.

## Considered Options

- Storing arrays of file IDs on business records would make each form easy to load. Finding every reference before deleting a **File** would require searching every participating table and field.
- A separate join table per module would allow foreign keys to each business record. Every new module would need a migration and its own contribution to the global reference check.
- A separate request to attach or detach files could succeed even if the record failed to save. A cancelled edit could then remove a document from the saved record.

## Consequences

- [The shared table](../../packages/db/drizzle/0021_add_file_attachments.sql) identifies a reference by entity type, stable record ID, field and file ID. Each field has its own order. Reordering preserves the original linking **User** and time. Reusing a **Standalone File** adds a reference without copying the content or changing the uploader.
- A foreign key protects the **File**, but a polymorphic record ID cannot point to every business table. Each module registers its fields and [readable records](../../apps/api/src/modules/attachments/references.ts). Its service resolves and authorizes the target record, then calls [syncAttachments](../../apps/api/src/modules/attachments/service.ts) in the same transaction. Deleting a record removes all its references in that transaction, including those hidden from the editor.
- The browser submits ordered file IDs through the business operation. There is no general endpoint for binding files to arbitrary records. Each submitted field replaces its complete selection. Omitting a field preserves it and sending an empty list clears it. A failed validation rolls back both the record and its references. Upload confirmation alone creates no reference.
- A chat message identifies its record by thread and message ID. Its first submission commits the ordered references, the User message and the **Agent Run** reservation together. Saving the transcript again cannot recreate a removed reference. Business forms retain their own first-use rules.

The [example service](../../apps/api/src/modules/attachment-examples/service.ts) shows the transaction boundary. [ADR-0016](0016-source-based-file-retention.md) covers retention after detachment and [ADR-0017](0017-file-and-record-authorization.md) covers partially visible fields.
