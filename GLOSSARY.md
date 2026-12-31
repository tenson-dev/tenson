# Tenson

Tenson is an independently maintained, open-source, business-agnostic general-purpose enterprise back-office and AI Agent development foundation providing hierarchical organization management, dynamic role-based permissions, five-level row-level data isolation, auditing, background scheduling, operational monitoring, and extensible AI Agent governance.

## Language

### Identity & Access

**User**:
A back-office identity provisioned by an administrator or an enabled **Identity Provider** and assigned to exactly one **Department**, identified by an immutable login `username` (登录用户名) and a mutable display `name` (姓名). Deleting a **User** archives the record via `deletedAt` (revoking active **Sessions** and **Role** bindings while keeping historical foreign keys traceable) and frees the `username` and `email` for reuse among active **Users**.
_Avoid_: Account, member, employee, staff

**Session**:
An active authenticated login instance of a **User** that can be inspected or immediately revoked.
_Avoid_: Token, login state

**Trusted Origin**:
An HTTP(S) origin authorized to initiate credential requests and Cookie **Session** writes. The separate CORS allowlist controls which cross-origin clients can read API responses.
_Avoid_: Trusted domain, CORS origin

**Password History**:
A bounded record of a **User**'s retired password hashes, consulted by the password reuse **System Setting** when changing credentials.

**MFA Factor**:
A second authentication factor enrolled by a **User**—either an authenticator app (TOTP secret encrypted with record-bound AAD) or a WebAuthn Passkey—required during sign-in when the **System Setting** MFA policy is active.

**Recovery Code**:
A single-use fallback credential generated in sets for a **User** with enrolled **MFA Factors**, stored only as a keyed hash and permanently consumed upon verification.

**API Key**:
An expiring, revocable Bearer credential with an explicit **Permission** subset. A Personal Access Token is an API Key issued to a human **User**. An API Key for a **Service Account** uses the same authorization rules.

**Service Account**:
A dedicated **User** with no interactive sign-in methods. An authorized administrator manages its **API Keys** within **Data Scope** and Role governance.

**Identity Provider**:
An enterprise identity source that authenticates a **User**. An external identity binding maps the provider, issuer, and stable subject to one **User**.

**Super Admin**:
A privileged **User** holding the reserved super-administrator **Role** who bypasses **Permission** and **Data Scope** restrictions and cannot be modified, disabled, or impersonated by non-super-admins. At least one enabled **User** must retain the active **Super Admin** **Role**.
_Avoid_: Root, admin, system user

**Impersonation**:
An audited **Session** in which an authorized **User** acts temporarily as another **User**, recording the acting operator alongside the target identity.
_Avoid_: Proxy login, switch user, shadow login

**Role**:
A named authorization bundle linking a set of **Permissions** with one **Data Scope** rule, assignable to multiple **Users**.
_Avoid_: Group, profile

**Permission**:
An atomic capability code representing access to a navigation section, view, or business action, defined in code as the single source of truth.
_Avoid_: Privilege, right, menu item, ACL

**Authorization Snapshot**:
A cached, derived view of a **User**'s effective **Permissions**, **Department** hierarchy position, and unioned **Data Scope** rules, invalidated immediately when roles or assignments change without ending the **Session**.
_Avoid_: Permission cache, session claims

**Access Diagnosis**:
A read-only, live explanation of a **User**'s effective **Permissions**, **Role** provenance (including disabled **Roles**), unioned **Data Scope** coverage, and hypothetical access verdicts—optionally narrowed by an active **API Key**—bounded by the inspecting administrator's own **Data Scope** and credential privacy rules.
_Avoid_: Diagnostic Snapshot, permission debugger, ACL check, permission cache

### Organization & Data Isolation

**Department**:
A node in the hierarchical organization tree that owns **Users** and scopes business records, with parent changes guaranteed to remain acyclic.
_Avoid_: Org unit, team, branch, group

**Data Scope**:
The row-level visibility and mutation boundary granted by a **Role**—one of all records, custom **Departments**, own **Department**, own **Department** and descendants, or self-created records—combined by union across a **User**'s **Roles** and defaulting to deny-all when none apply.
_Avoid_: Row permission, visibility filter, access level

**Tenant**:
An isolated customer organization owning its own **Departments**, **Roles**, **Users**, and business records in the multi-tenant SaaS edition.
_Avoid_: Workspace, company, org

### System Operations & Governance

**Dictionary**:
A named lookup catalog of typed **Dictionary Items** used for consistent status labels, selectable options, and tabular import/export value translation.
_Avoid_: Enum table, lookup list, code table

**Dictionary Item**:
A single selectable value and display label belonging to a **Dictionary**.
_Avoid_: Dict entry, option, code value

**System Config**:
A globally managed runtime key-value entry controllable by authorized **Users** without redeploying the application.
_Avoid_: Env var, parameter, preference

**System Setting**:
A typed, grouped, code-declared application option backed by a **System Config** with defined validation, default value, exposure scope, and runtime consumers.
_Avoid_: Site option, global preference, feature flag

**Notice**:
An administrator-authored internal broadcast announcement published to all back-office **Users** with a draft, publish, revoke, and republish lifecycle.
_Avoid_: Bulletin, broadcast, post, system alert

**Notification**:
An immutable, event-driven message dispatched to an individual **User** across one or more channels according to its **Notification Topic** rules and **User** preferences.
_Avoid_: Private notice, system notice, alert message

**Notification Topic**:
A code-declared subscription subject grouping related **Domain Events** that share default delivery channels, **User** preference toggles, quiet-hours behavior, and mandatory delivery rules.
_Avoid_: Notification category, subscription type, alert group

**Notification Delivery**:
A tracked per-recipient, per-channel dispatch record for a **Notification** recording its lifecycle status and redacted diagnostic metadata without exposing raw message content to operational consoles.
_Avoid_: Mail log, send record, push log

**Notification Center**:
The current **User**'s unified inbox combining live pending approval requests, personal **Notifications**, and broadcast **Notices**. Resolving a pending approval removes it from the live count without leaving a stale inbox entry.
_Avoid_: Alert drawer, message center, notice bell

**Audit Log**:
An append-only record of a state-changing back-office action—capturing actor, optional **Impersonation** actor, **Session**, and redacted change details—protected from manual modification or deletion until automated retention purge.
_Avoid_: Operation log, activity log

**Login Log**:
An append-only record of a **User** authentication attempt—whether succeeded or failed—capturing network and client context, protected from manual modification or deletion until automated retention purge.
_Avoid_: Auth log, sign-in history

**Blind Index**:
A keyed lookup value that locates candidate records for a protected field. A match is confirmed against the authenticated field value before it affects results.

**Scheduled Job**:
A dynamically configurable recurring or on-demand background task whose runs are recorded as **Job Logs**.
_Avoid_: Cron, task, worker

**Job Log**:
An execution record of a single **Scheduled Job** run capturing trigger source, outcome status, duration, redacted summary, and optional error stack until automated retention purge.
_Avoid_: Task log, execution history, run log

**Domain Event**:
A code-declared, typed business occurrence emitted after a state change commits and fanned out in-process to registered subscribers such as **Outbound Webhooks**.
_Avoid_: Webhook event, message, trigger

**Outbound Webhook**:
A configured HTTP(S) callback subscription that receives HMAC-SHA256 signed **Domain Event** notifications asynchronously via BullMQ, protected against SSRF and backed by delivery logs, exponential retry, dead-letter tracking, manual or batch replay, and sliding-window health alerting.
_Avoid_: Hook, callback, push notification

**Diagnostic Snapshot**:
A redacted, allowlist-assembled operational report capturing runtime health, dependency status, queue counts, and non-sensitive configuration for troubleshooting without exposing credentials, personal data, or raw payloads.
_Avoid_: Debug dump, env dump, system backup

### Files & Attachments

**File**:
The original content held in private storage, with its own identity, source and retention terms. Two **Files** can share a name.
_Avoid_: Attachment, download link

**Standalone File**:
A **File** uploaded through file management for reuse across records. Once released for use, it stays in storage even after its last **Attachment Reference** is removed.
_Avoid_: Unlinked file, public file

**Business Attachment**:
A **File** uploaded directly from a business form. Its retention depends on the temporary upload period and its business **Attachment References**. A chat message can reference it only while a business record still does.
_Avoid_: Linked file, selected file

**Attachment Field**:
A named part of a record that defines which **Files** it accepts, including their count, format, size and source. A chat message has its own ordered field.
_Avoid_: Upload control, file picker

**Attachment Reference**:
An ordered link from one record's **Attachment Field** to a **File**. The **User** who created the link can differ from the original uploader.
_Avoid_: File copy, upload

**File Association Status**:
A **File** in file management is linked if any **Attachment Reference** exists, even if the **User** cannot see it. It is unlinked when none exist.
_Avoid_: File status, retention status

**Pending Scan**:
A confirmed **File** awaiting a scan verdict. It keeps the upload deadline and cannot be downloaded, previewed or linked to a record.
_Avoid_: Unconfirmed, ready

**Quarantined File**:
A **File** that the scanner flagged. It stays inaccessible until cleanup removes the object.
_Avoid_: Failed scan, pending scan

**Pending Cleanup**:
An internal retention stage for a deleted or expired **File** awaiting removal from storage. The **File** has already left file management.
_Avoid_: Unlinked, recycle bin

**Orphan Object**:
A stored object under a managed storage prefix past the upload grace period that has no owning database record, distinct from a retained archive without database tracking and an unmanaged external prefix.
_Avoid_: Unlinked file, dangling file, junk object

### Excel Import & Export

**Import Definition**:
A business module's rules for the columns it accepts, how it validates and matches rows, and which changes an import may make.
_Avoid_: Upload template, import mapping

**Match Key**:
A business identifier that an **Import Definition** designates to link an incoming row to one existing record. Other unique fields can reveal conflicts without identifying the record to update.
_Avoid_: Lookup column, deduplication key

**Import Conflict Policy**:
The rule for handling an incoming row that matches an existing record. Depending on the **Import Definition** and the **User**'s **Permissions**, the import can reject the batch, skip the record or update permitted fields.
_Avoid_: Overwrite mode, duplicate flag

**Import Error Report**:
A workbook that identifies rejected rows by their original row numbers and lists the reasons each row failed validation.
_Avoid_: Failed import, error log

**Export Definition**:
A business module's rules for which records and columns a **User** may export, how the records are ordered and how values appear in the workbook.
_Avoid_: Download template, column preset

**Export Job**:
An asynchronous background transfer that streams large tabular datasets into managed file storage and notifies the requesting **User** upon completion.
_Avoid_: Download task, report job

**Export Artifact**:
The stored workbook produced by an **Export Job**. It preserves the data the requesting **User** was entitled to export when the job ran.
_Avoid_: Export task, attachment

### Localization & Preferences

**Locale**:
A standardized language and regional identifier (such as Simplified Chinese, US English, or Japanese) that governs display text, formatting conventions, and localized API output for a **User** or request, remaining isolated to the acting operator during **Impersonation**.
_Avoid_: Lang, language, i18n code

**Time Zone**:
A regional time-zone preference for a **User** or request (explicitly chosen or following the client device) that governs timestamp presentation, calendar-day filter boundaries, and **Export Job** formatting while staying isolated to the acting operator during **Impersonation** and independent of **Scheduled Job** schedules.
_Avoid_: TZ, UTC offset, local time

**Entity Translation**:
A per-**Locale** localized field override attached to a registered database record (such as a **Dictionary** or **Dictionary Item**), falling back to the record's default-locale text when absent.
_Avoid_: I18n field, localized column, message catalog

### AI Agent

**Agent Memory**:
A durable fact or preference extracted from a **User**'s own messages and retained across threads, updated when the **User** corrects it and removed on explicit request in chat or Account Center. It is strictly isolated per owning **User**, **Session**, and **API Key** boundary. Deleting an **Agent Memory** leaves original conversation threads intact, and **Impersonation** **Sessions** cannot view or delete the target **User**'s **Agent Memories**.
_Avoid_: Chat history, prompt cache, user profile notes

**Agent Definition**:
The managed identity of an agent, addressed by an immutable slug. It owns operational metadata—display name, description, enabled status, and visible **Roles**—and points to its currently published **Agent Definition Version** plus at most one unpublished working draft. A definition cannot grant **Permissions** to its caller.

**Agent Definition Version**:
An immutable, sequentially numbered snapshot of an **Agent Definition**'s behavioral configuration—instructions, optional chat **Model Assignment**, built-in tools, delegation settings, and bound **Agent Skills**, **MCP Tool Sources**, and **Knowledge Bases**—created on publish or rollback (which publishes a new version from a historical snapshot). Live runs execute only the published version, while an unpublished draft remains isolated for editing and pre-release evaluation.
_Avoid_: Prompt version, config snapshot

**Knowledge Base**:
A collection of indexed documents owned by a **Department**. Its role policy narrows **Data Scope**. Indexing and retrieval use the global knowledge **Model Assignment** and **System Settings**.

**Knowledge Document**:
A **Standalone File** imported into one **Knowledge Base** with an **Attachment Reference**. Each indexing attempt tracks its status, chunk count and embedding space.

**Knowledge Section**:
A bounded parent unit of a **Knowledge Document**—such as a heading section or a complete table with its heading path—returned as retrieval context when one or more of its **Knowledge Chunks** match.
_Avoid_: Parent chunk, context block

**Knowledge Chunk**:
A numbered text span from a **Knowledge Document**—optionally belonging to a **Knowledge Section**—with a source location, search terms and an embedding. Only completed documents in the current embedding space can publish chunks.

**Document Parser**:
A pluggable reader that converts a **File** into structured text blocks with source locations and structural hierarchy—and optionally performs OCR on scanned pages—before chunking into a **Knowledge Base**.
_Avoid_: OCR engine, text extractor, doc reader

**Agent Workspace**:
The dedicated full-page multi-thread conversation view (`/agent/chat`) under the **AI Agent** module that switches between visible agents. Only the `copilot` threads and runtime state are shared with the global right-hand Copilot drawer.
_Avoid_: Chatbot tab, AI page

**Model Connection**:
A named provider or gateway endpoint with a write-only credential shared by one or more **Agent Models**. Changing its credential affects every model using the connection. Removing its last reference retires the connection.

**Agent Model**:
A model ID on a **Model Connection** registered for one model type (`llm`, `embedding`, `rerank`, or `asr`). A language model (`llm`) can additionally enable vision input (`supportsVision`) for images and scanned PDFs. Its display name and enabled state belong to the catalog. Registration alone does not select a model for an **Agent Run**.

**Model Assignment**:
The selection of an enabled **Agent Model** for a specific purpose. Conversation (`chat`) is required. Memory extraction and reconciliation (`memory`) paired with memory embeddings (`memoryEmbedding`), knowledge indexing and search (`knowledgeEmbedding`, optionally paired with `knowledgeRerank`), evaluation (`evaluation`), and attachment transcription (`attachmentTranscription`) are optional and degrade cleanly when absent. Only language model assignments specify an API protocol, optional reasoning effort, an optional **Model Fallback Chain** and an optional timeout per attempt. When enabled, the evaluation assignment also sets the percentage of eligible replies sampled for model evaluation.

**Model Fallback Chain**:
An ordered list of distinct, enabled language models excluding the primary **Agent Model**. A retryable upstream failure can advance the chain only before the first reply content or tool call. The **Agent Run** records the selected model and the reasons for switching.

**Agent Skill**:
A permission-scoped Markdown procedure (either packaged in code or managed in PostgreSQL via `/agent/skills`) loaded on demand by an agent to guide multi-step operational workflows without granting **Permissions** beyond the acting **User**'s **Authorization Snapshot**.
_Avoid_: Prompt template, bot script, plugin

**MCP Tool Source**:
A remote Model Context Protocol server (`http` Streamable HTTP or `sse`, never `stdio`) registered in Admin (`/agent/mcp`) with encrypted credentials, SSRF validation, an administrator-approved tool allowlist, and explicit RBAC **Permission** and human-in-the-loop approval policies.
_Avoid_: External plugin, raw tool endpoint

**Agent Automation**:
A private workflow owned by one **User**. A recurring or one-time trigger starts a separate conversation under the owner's current **Authorization Snapshot**, **Data Scope** and **AI Metering** quota. Read-only mode excludes writes. Confirmation mode requires approval for each ungranted write. Automatic writes still require approval for ungranted destructive actions. **Impersonation** cannot access automations. Only the owner can open briefings and follow up in the conversation; failures and automatic pauses always produce a **Notification**, while success delivery follows the owner's settings and is skipped for test runs.

**Agent Automation Grant**:
An ongoing approval from the owner of one **Agent Automation** for a previously approved tool. Revoking it restores the automation's approval policy. A grant confers no **Permission** and cannot override read-only mode or enable automation management.

**Agent Run**:
One server-side execution of an agent loop within a thread (`agent_runs`), linked to its immutable **Run Evidence**, any human-in-the-loop approval or form interrupts (`agent_interrupts`), and OpenTelemetry `traceId`. The operational console (`/agent/runs`) exposes run metadata, **Run Evidence**, and single-run redacted exports within **Data Scope** without revealing raw conversation transcripts or duplicating the compliance **Audit Log**.
_Avoid_: AI log, execution trace table

**Run Evidence**:
The immutable, redacted execution record captured during an **Agent Run**—linking the active **Agent Definition Version**, **Authorization Snapshot** summary, ordered tool calls, **Knowledge Base** retrieval citations, delegated sub-agent traces, and approval outcomes—retained independently of thread deletion for incident review and compliance export without exposing conversation transcripts.
_Avoid_: Flight recorder, transcript dump, debug trace

**Code Sandbox**:
The isolated boundary for code and scripts executed during an **Agent Run**, optionally provided by self-hosted containers. Output artifacts are managed as **Files**.
_Avoid_: Code runner, script engine, execution environment

**Evaluation Dataset**:
A named set of synthetic prompts, keyword rules and optional reference answers for comparing an **Agent Definition** across offline runs against either a pinned **Agent Definition Version** or its current unpublished draft (frozen at enqueue time). Offline runs use **AI Metering** and have no access to conversation history or business tools.

**AI Metering**:
Usage accounting and quota enforcement scoped strictly to AI consumption (`ai.requests`, `ai.tokens`, `eval.judge`) under `/agent/metering`. Non-AI controls—such as **API Key** request throttling, **Export Job** row caps, and file storage limits—belong to standard rate limiting and **System Settings** rather than metering ledgers.
_Avoid_: Global billing, API quota ledger
