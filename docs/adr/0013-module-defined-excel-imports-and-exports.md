# Business modules define Excel imports and exports independently

An exported **User** row can contain a masked phone number and **Role** names, while creating a **User** requires an initial password and checks on any **Role** assignments. Each module registers an **Import Definition**, an **Export Definition**, or both. The module owns its business rules and authorized queries, while the framework handles workbooks, validation feedback and background execution.

## Considered Options

- Copying the **User** workflow into each module would spread password and **Role** handling into unrelated imports. Each copy would need its own fixes for parsing, error reporting and file limits.
- Deriving writes from export columns or unique indexes would make a display choice or a database constraint determine which record an import can change. A unique email address can reveal a conflict even when the module forbids updates.
- Committing each valid row as it arrives would shorten individual transactions. It would also make a corrected workbook unsafe to resubmit because earlier rows might already have been created.

## Consequences

- The [module registry](../../apps/api/src/lib/runtime/excel-modules.ts) supplies the static [OpenAPI contracts](0002-openapi-static-codegen-over-rpc.md) and the HTTP routes. The API and independent worker each build their export registry from the same definitions. A module can add an export without changing the worker or the export center.
- The framework validates the entire batch before any business write. The module declares its **Import Conflict Policy** choices and must supply a **Match Key** to allow skipping or updating. Updating also requires the module's edit **Permission**. Ambiguous matches and targets outside **Data Scope** reject the batch. **User** imports allow creation only.
- The module rechecks authorization, matches and related records in the transaction that commits the batch. A changed version invalidates a planned update. An explicit skip requires the same valid, authorized match. A row skipped because it needed no changes must still agree with the supplied update values. A conflict rolls back the batch, even when writes run in chunks.
- Synchronous exports and **Export Jobs** use the same filters, ordering, [Data Scope](0004-ltree-org-tree-and-app-layer-datascope.md) and column mappings. For a selection, the output must contain every requested record exactly once. Equal counts alone cannot detect a substituted record.

The [integration guide](../../apps/web/content/docs/excel-import-export.en-US.mdx#add-excel-to-a-business-list) shows how to register a module. [ADR-0014](0014-module-authorization-for-excel-files.md) covers access to stored workbooks.
