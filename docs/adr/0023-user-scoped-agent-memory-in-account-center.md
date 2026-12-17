# User-scoped Agent Memory in Account Center

**Agent Memory** is personal **User** data whose lifecycle and scope differ from individual chat threads: entries persist across conversations for up to 30 days (capped per **User**) and remain isolated by owning **User**, **Session**, and **API Key**. Storing and managing those entries as a full modal dialog inside the Copilot chat drawer conflates thread-scoped conversation controls with account-level personal data governance.

The primary management view for **Agent Memory** lives in Account Center under the dedicated `memories` tab (`/account?tab=memories`), alongside **Session** login devices, **API Key** credentials, and regional preferences. Keeping it in its own tab rather than inside the Preferences form avoids mixing instant-delete personal records with dirty-tracked **Locale** and **Time Zone** saves.

Consistent with personal **API Key** governance and backend `blockImpersonation` enforcement, the Account Center **Agent Memory** tab is rendered only when `AI_ENABLED` is advertised, the **User** holds the assistant chat **Permission**, and the active **Session** is not an **Impersonation** session. During **Impersonation** or when AI is disabled, Account Center omits the tab without modifying the rest of the page.

To avoid cluttering the conversation surface or duplicating memory controls across UIs, the Copilot chat drawer does not render any memory management dialog, panel, or shortcut button; **Users** inspect and forget their **Agent Memories** exclusively in Account Center (`/account?tab=memories`).
