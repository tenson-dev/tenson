# Authorize files and business records independently

A **User** can own a product manual without being allowed to read the contracts that use it. A contract reader can likewise lack access to that manual. We apply the [Data Scope](0004-ltree-org-tree-and-app-layer-datascope.md) of the original **Standalone File** and the record separately, and use the record's read rules for linked **Business Attachments**.

## Considered Options

- Letting a reference grant access to the original would allow a record editor to share a **Standalone File** outside its **Department** scope just by attaching it.
- Requiring file management access to read every attachment would exclude readers who only work inside a business module. Using file visibility to reveal all references would disclose restricted record numbers and field names.
- Using the editor's visible references for deletion would let one **User** remove another's document. A global reference check protects the original without disclosing the restricted records.

## Consequences

- **Upload.** A business form needs upload **Permission** for a local upload. Requesting and confirming a **Standalone File** also require list **Permission** because file management keeps the original independently of any record.
- **Reuse.** The **Attachment Field** must allow selection. Adding a **Standalone File** requires [list and download permissions](0005-code-owned-permissions-and-static-routes.md) and authority to create or update the target record within its scope. The API checks file **Data Scope** against the original uploader and **Department**. Reuse requires no upload **Permission**. The server rechecks new references at save time. Moving a file to another field or record creates a new reference.
- **Download.** The API requires download **Permission** and an available **File**. A business route also verifies a readable record and an actual reference in the requested field. The [generic download route](../../apps/api/src/modules/storage/service.ts) checks file scope for a **Standalone File**, a readable reference for a linked **Business Attachment**, and uploader identity for a temporary **Business Attachment**.
- **Editing.** A record reader needs no file management menu access. If a **Standalone File** is outside the reader's scope, the module omits its metadata and flags the field as restricted. The [record transaction](0015-polymorphic-attachment-references.md) rejects replacement of a partially visible field. Omitting that field preserves every reference.
- **File management.** [Search, summaries and counts](../../apps/api/src/modules/storage/management.ts) include only readable records. An original with only hidden references still shows as linked. Deleting a **Standalone File** requires list and delete **Permissions**, file scope, availability and [zero references globally](0016-source-based-file-retention.md). Even a **Super Admin** cannot delete an original in use.
- **Chat.** A message reference establishes which file was submitted. Each read also requires thread ownership, chat and download **Permissions**, and current authority over the original. A **Standalone File** requires list permission and file scope. A **Business Attachment** requires a readable business record independent of chat. A chat upload requires file scope and the same **User**, agent and **API Key** boundary. A **Session** only sees threads with no API Key. File management omits private thread details.
