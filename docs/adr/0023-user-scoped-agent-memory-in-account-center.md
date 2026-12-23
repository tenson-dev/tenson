# User-scoped Agent Memory in Account Center

**Agent Memory** is personal **User** data. Extracted facts and preferences persist across conversations without expiry or count-based eviction. Each memory is isolated by owning **User**, **Session** and **API Key**.

After a completed turn, the language model assigned to memory under ADR-0026 extracts durable details and explicit requests to forget a specific subject. Embeddings select candidates within the same identity. Equivalent statements produce no write. Corrections replace the matching memory and vector under the same ID. A direct request to forget removes only matching entries. Deleting a memory leaves the original conversation intact. Concurrent changes invalidate stale writes.

Storing and managing those entries as a full modal dialog inside the Copilot chat drawer conflates thread-scoped conversation controls with account-level personal data governance.

The primary management view for **Agent Memory** lives in Account Center under the dedicated `memories` tab (`/account?tab=memories`), alongside **Session** login devices, **API Key** credentials, and regional preferences. Keeping it in its own tab rather than inside the Preferences form avoids mixing instant-delete personal records with dirty-tracked **Locale** and **Time Zone** saves.

Consistent with personal **API Key** governance and backend `blockImpersonation` enforcement, the Account Center **Agent Memory** tab is rendered only when `AI_ENABLED` is advertised, the **User** holds the assistant chat **Permission**, and the active **Session** is not an **Impersonation** session. During **Impersonation** or when AI is disabled, Account Center omits the tab without modifying the rest of the page.

To avoid cluttering the conversation surface or duplicating memory controls across UIs, the Copilot chat drawer does not render any memory management dialog, panel, or shortcut button; **Users** inspect and manually delete their **Agent Memories** in Account Center (`/account?tab=memories`).
