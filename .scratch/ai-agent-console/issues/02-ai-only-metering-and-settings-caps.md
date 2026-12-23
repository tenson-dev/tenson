# 02: AI-Only Metering Migration, System Settings Export/Storage Caps, and Retirement of System Metering

**What to build:** Narrow **AI Metering** exclusively to `ai.requests`, `ai.tokens`, and `eval.judge`, migrate metering permissions (`agent:metering:{list,create,update,delete}`) and the quota + 30-day **Department** usage console from `/system/metering` to `/agent/metering` (mounted only when AI is enabled), retire `/system/metering`, remove `api.requests` hot-path metering from Bearer **API Key** requests, and move Excel export row caps and file storage capacity limits to typed **System Settings** enforced directly on export and upload endpoints even when AI is disabled.

**Blocked by:** 01: AI Agent Permission Module, Sidebar Gate, and Full-Page Agent Workspace

**Status:** ready-for-agent

- [ ] Shared metering metric codes, schemas, policies, and API validation accept only `ai.requests`, `ai.tokens`, and `eval.judge`, rejecting retired non-AI metrics (`api.requests`, `export.rows`, `storage.bytes`)
- [ ] Metering routes and `/agent/metering` enforce `agent:metering:{list,create,update,delete}` permissions and are mounted/visible only when AI is enabled (while `/system/metering` route, menu entry, and `system:metering:*` permission codes are completely removed)
- [ ] Bearer **API Key** authentication and request middleware no longer query metering quotas or write `usage_events` rows for `api.requests`, relying on standard rate-limiting middleware and preserving existing last-used tracking and revocation checks
- [ ] Typed `strict-db` **System Settings** (conforming to ADR-0012) are added for maximum export rows per export operation and maximum managed file storage capacity in bytes, configurable under `/system/settings` with tri-lingual labels and validation
- [ ] Synchronous exports, asynchronous **Export Jobs**, and file upload/confirmation flows enforce the configured **System Settings** hard caps directly and return clear domain errors when exceeded, operating identically regardless of whether `AI_ENABLED` is `true` or `false`
- [ ] `/agent/metering` renders AI-only quota CRUD and 30-day **Department** usage charts without any non-AI metric options or redundant single-page controls, and passes backend integration tests, Admin component tests, OpenAPI check, i18n check, and architecture guards
