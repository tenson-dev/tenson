<div align="center">
  <h1><img src="./apps/admin/public/tenson.svg" alt="Tenson" width="220" /></h1>
  <p><strong>A business-agnostic foundation for enterprise RBAC administration with a built-in AI Agent platform</strong></p>
  <p>
    <a href="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml"><img src="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://github.com/tenson-dev/tenson/releases"><img src="https://img.shields.io/github/v/release/tenson-dev/tenson?include_prereleases&amp;label=Release" alt="Release" /></a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.10-339933?logo=node.js&amp;logoColor=white" alt="Node.js >= 24.10" />
    <img src="https://img.shields.io/badge/pnpm-11.25-F69220?logo=pnpm&amp;logoColor=white" alt="pnpm 11.25" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PostgreSQL-17%20%2B%20pgvector-4169E1?logo=postgresql&amp;logoColor=white" alt="PostgreSQL 17 + pgvector" />
    <img src="https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&amp;logoColor=white" alt="OpenAPI 3.1" />
  </p>
  <p>
    <a href="https://tenson.dev/en-US/docs">Website &amp; Docs</a> · <a href="#quick-start">Quick Start</a> · <a href="#production-deployment">Production Deployment</a> · <a href="https://github.com/tenson-dev/tenson/issues/54">Product Roadmap</a> · <a href="./CHANGELOG.md">Changelog</a>
  </p>
  <p><a href="./README.md">简体中文</a> · <strong>English</strong> · <a href="./README.ja.md">日本語</a></p>
</div>

Tenson applies the same access rules to the admin console and AI Agents. When an agent calls a tool, the caller’s Permissions and Data Scope still apply. Teams can build their own modules and expose selected operations to agents.

## Copilot in Action

![Copilot shows a contractor deactivation form, requests approval and links to the audit record](./docs/assets/demo-copilot-hitl.gif)

Copilot finds a contractor within the operator’s Data Scope, pauses for human approval before the high-risk change, then disables the User, revokes their Sessions and records the approval ID in the Audit Log.

| ![Agent Workspace showing the reason for deactivation and controls to approve or reject the change](./docs/assets/showcase-agent-hitl.png)<br>**Agent Workspace and human approval** |    ![Department tree beside a User list showing Department, Role and status](./docs/assets/showcase-users-rbac.png)<br>**Department tree and User Roles**    |
| :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------: |
|     ![30-day AI usage chart by Department with global, Department, User and agent quota rules](./docs/assets/showcase-agent-metering.png)<br>**AI usage and four quota scopes**      | ![Role list in dark mode showing all five row-level Data Scope options](./docs/assets/showcase-dark-governance.png)<br>**Roles and Data Scope in dark mode** |

## Core Capabilities

### Organization & RBAC Governance

- **Department tree** — PostgreSQL `ltree` supports ancestor and subtree queries. Moving a Department updates all descendant paths in one transaction.
- **Permission catalog** — Static route guards and API authorization share the Permission codes defined in `PERMISSION_CATALOG`.
- **Row-level Data Scope** — Each Role grants one of five scopes (All, Custom Departments, Own Department, Department & Subtree, or Self Only). Reads and writes use the union of all assigned scopes.

### Identity, Security & Compliance

- **Authentication** — Native Cookie Sessions live in PostgreSQL and can be revoked immediately. Tenson hashes passwords with Argon2id and records the operator behind each Impersonation.
- **MFA and SSO** — Tenson supports enterprise OIDC SSO and multi-factor authentication with TOTP, WebAuthn Passkeys and single-use Recovery Codes.
- **Programmatic access** — Issue expiring, revocable API Keys with a specific set of Permissions to Users and Service Accounts.
- **Data protection** — Record-bound AES-256-GCM protects sensitive fields. Blind Indexes support equality searches. Administrators can rotate both keys.
- **Audit and compliance** — Append-only Audit Logs and Login Logs support cold archiving before retention policies remove old entries.
- **API and event delivery** — Redis provides tiered rate limiting and request idempotency. Outbound Webhooks support HMAC-SHA256 signatures, SSRF checks and replay of failed deliveries.

### AI Agent Platform & AI Metering

- **Agent Definitions** — Configure instructions, tools and visible Roles for each agent at `/agent/definitions`. Subagents can only perform read-only work within the caller’s Permissions, with limits on delegation depth and count.
- **Agent Workspace** — Switch agents at `/agent/chat` or open the global Copilot drawer from any page. Both share Copilot threads, replay persisted SSE events after reconnecting and support context compaction for long conversations.
- **Multimodal input** — Attach documents, read images and PDFs with vision models, transcribe audio and video soundtracks, or dictate a message.
- **Model management** — Manage Model Connections and `llm`, `embedding`, `rerank` and `asr` models at `/agent/models`. Discover and pull local Ollama models or run A/B tests. Set Model Assignments and Model Fallback Chains at `/agent/settings`.
- **Knowledge Bases** — Combine pgvector similarity search with PostgreSQL full-text search and optional reranking at `/agent/knowledge`. Department Data Scope and Role restrictions both apply to retrieval.
- **Agent Skills and Code Sandbox** — Manage on-demand procedures at `/agent/skills`. For isolated script execution, self-host the optional [sandbox gateway](./services/sandbox-gateway).
- **MCP Tool Sources** — Connect remote servers at `/agent/mcp` with encrypted credentials, per-user OAuth 2.1, host allowlists for SSRF protection and administrator-approved tool allowlists.
- **Agent Memory and Agent Automations** — Review and delete personal memories across threads, schedule work at `/agent/automations` and handle asynchronous human-in-the-loop (HITL) approvals in the Notification Center inbox.
- **Runs and evaluation** — Inspect Agent Runs and approvals at `/agent/runs`, trace calls with Phoenix or Langfuse and compare models and prompts offline with Evaluation Datasets.
- **AI Metering** — The always-on module records requests, tokens and model evaluations by default. View usage and set quotas at `/agent/metering` across four scopes (global, Department, User and agent).
- **Downstream extensions** — Implement tools and forms in your own module and register them declaratively in [`custom-tools.ts`](./apps/api/src/modules/agent/tools/custom-tools.ts), following [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md).

### Admin Workspace, Content & Engineering

- **API contract** — Hono’s static OpenAPI 3.1 contract drives the generated React Query SDK and interactive Scalar reference at `/reference`.
- **Interface and content** — Admin uses TanStack Start, React 19 and Tailwind CSS v4. `@tenson/ui` brings together shadcn/ui, `@ui-sdk/react` and Tiptap 3 for tables, conversations and rich-text Notices.
- **Localization** — Admin and API support `zh-CN`, `en-US` and `ja-JP`. Time Zone preferences apply to timestamps, date filters and exports.
- **Files and Excel** — Attachment References link records to private S3 Files with optional ClamAV scanning. Excel imports validate the whole batch before writing. BullMQ processes large Export Jobs asynchronously.
- **Operations** — Manage Scheduled Jobs, monitor server and Redis health and receive real-time SSE updates for Notices, completed exports and Session revocations.
- **Developer tools and docs** — Scaffold full-stack modules with Plop via `pnpm gen:module`. Cloudflare Pages hosts the [trilingual Fumadocs site](https://tenson.dev).

## Architecture

```mermaid
flowchart TB
  Browser --> Edge["Caddy / Vite Dev Proxy"]
  Edge -->|Pages| Admin["apps/admin · TanStack Start :3000"]
  Edge -->|"/api/* · /doc · /reference"| API["apps/api · Hono :3001"]
  Admin -->|SSR| API
  API -->|Enqueue| Redis["Redis 7 · BullMQ"]
  Redis -->|Dispatch| Worker["Dedicated Worker · apps/api<br/>Scheduled Jobs · Knowledge Indexing<br/>Exports · Mail · Webhooks"]
  API & Worker --> DB["PostgreSQL 17<br/>ltree · pgvector"]
  API & Worker --> Files["S3 / RustFS"]
  API & Worker -.-> Models["LLM Providers / Ollama"]
  API -.-> Tools["MCP Servers<br/>Sandbox Gateway"]
  API -.-> Traces["Phoenix / Langfuse"]
```

Production uses Caddy and a dedicated Worker that consumes BullMQ jobs. Local development uses Vite’s proxy and runs workers inside the API process by default. Dashed arrows indicate optional integrations.

- [Same-Origin Boundary · ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md) — Browsers reach the API through same-origin paths. Admin also fetches data over HTTP during server-side rendering.
- [Single-Tenant First · ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md) — v0.2.0 uses a single-tenant model with centralized Data Scope checks for reads and writes.
- [Business-Agnostic Foundation · ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) — Core provides shared infrastructure and declarative extension points. Downstream modules own industry-specific logic and channel integrations.

## Workspace Structure

| Path                       | Responsibility                                                                           |
| :------------------------- | :--------------------------------------------------------------------------------------- |
| `apps/admin`               | TanStack Start admin console, static route guards and Agent Workspace                    |
| `apps/api`                 | Hono OpenAPI service, authentication, authorization and Worker entry point               |
| `apps/web`                 | Trilingual website and documentation built with Fumadocs and MDX                         |
| `packages/shared`          | Shared Zod schemas, Permission catalog, Data Scope types and error codes                 |
| `packages/db`              | Drizzle ORM schemas, migrations, field encryption and Data Scope queries                 |
| `packages/api-client`      | Generated `openapi-fetch` and React Query SDK                                            |
| `packages/ui`              | shadcn/ui, `@ui-sdk/react`, Tiptap 3 and AI elements in the [Design System](./DESIGN.md) |
| `packages/metering`        | AI usage events and server-side quota checks                                             |
| `packages/agent`           | Agent runtime, client, UI bindings and built-in Agent Skills                             |
| `services/sandbox-gateway` | Optional self-hosted gateway for containerized code execution                            |
| `tooling/plop`             | Full-stack module generator                                                              |
| `tooling/tsconfig`         | Shared TypeScript configuration                                                          |
| `docker/`                  | Multi-stage API and Admin Dockerfiles, PostgreSQL initialization scripts and Caddyfiles  |
| `ops/`                     | Helm chart (`ops/helm/tenson`) and backup and restore scripts                            |
| `docs/adr/`                | 31 architecture decisions spanning ADR-0001 through ADR-0032                             |
| `GLOSSARY.md`              | Canonical domain terms and definitions                                                   |

## Quick Start

### Local Development

Install Node.js 24 LTS (`>= 24.10.0`), pnpm `11.25.0` and Docker with Compose. Install FFmpeg (`ffmpeg` and `ffprobe`) only if you plan to process audio or video locally. Run the following from the repository root.

```bash
cp .env.example .env && pnpm install
pnpm infra:up
pnpm db:migrate && pnpm db:seed
pnpm dev
```

> [!NOTE]
> A freshly seeded local database creates a Super Admin with username `admin` and password `Aa123456!`. Use these credentials only for local development.

### Local Endpoints

| Service                                                 | URL                              |
| :------------------------------------------------------ | :------------------------------- |
| Admin console                                           | http://localhost:3000            |
| API readiness                                           | http://localhost:3001/readyz     |
| Scalar API reference                                    | http://localhost:3001/reference  |
| RustFS console                                          | http://localhost:9001            |
| Mailpit inbox                                           | http://127.0.0.1:18025           |
| Website and docs (start separately with `pnpm dev:web`) | http://localhost:3002/en-US/docs |

Tenson starts without model credentials. Before your first chat, enable a language model in [Model Management](https://tenson.dev/en-US/docs/ai-agent) and assign it to chat at `/agent/settings`. See the [local development guide](https://tenson.dev/en-US/docs/getting-started) for environment settings.

### Common Commands

```bash
pnpm dev                # Start Admin and API
pnpm build              # Build all workspaces
pnpm gen:module         # Scaffold a full-stack module

pnpm db:generate        # Generate migrations from Drizzle schemas
pnpm db:migrate         # Apply migrations
pnpm db:seed            # Seed system data and sync the Permission catalog

pnpm check              # Check formatting, lint, architecture, types and translations
pnpm architecture:check # Run architecture tests
pnpm i18n:check         # Check translation keys and ICU placeholders
pnpm openapi:check      # Regenerate the SDK and check for drift
```

| Test command             | Coverage and prerequisites                                                                  |
| :----------------------- | :------------------------------------------------------------------------------------------ |
| `pnpm test:unit`         | Unit, component and architecture tests without Docker                                       |
| `pnpm test:integration`  | API and database integration tests with Docker                                              |
| `pnpm test`              | Unit and integration suites plus repository checks with Docker                              |
| `pnpm test:build`        | Admin and docs artifacts after `pnpm build`                                                 |
| `pnpm test:e2e`          | Playwright flows with Chromium and an isolated test environment                             |
| `pnpm test:scaffold-e2e` | Module generation checks. Run separately because this temporarily changes the working tree. |

## Production Deployment

Pull the published v0.2.0 images from GHCR for `linux/amd64` or `linux/arm64`. The Worker and database migrations reuse the API image.

- `ghcr.io/tenson-dev/tenson-api:0.2.0`
- `ghcr.io/tenson-dev/tenson-admin:0.2.0`

For a new installation, copy the template in the repository root. For an existing installation, read [Upgrades and migrations](https://tenson.dev/en-US/docs/deployment/operations) ([repository copy](./apps/web/content/docs/deployment/operations.en-US.mdx)) first.

```bash
cp .env.production.example .env.production
```

Set `API_IMAGE` and `ADMIN_IMAGE` in `.env.production` to the tags above. Configure the domain, HTTPS URL, database and Redis passwords, separate secrets and private S3 storage. Export `SEED_SUPER_ADMIN_EMAIL` and `SEED_SUPER_ADMIN_PASSWORD` in the current shell to create the first Super Admin.

```bash
pnpm prod:config
docker compose --env-file .env.production -f docker-compose.prod.yml pull api admin
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm migrate
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps \
  --env SEED_SUPER_ADMIN_EMAIL --env SEED_SUPER_ADMIN_PASSWORD \
  api node --conditions=production --enable-source-maps apps/api/dist/scripts/seed.js
pnpm prod:up
```

Sign in at `APP_URL` and check `/livez` and `/readyz`.

The [deployment guide](https://tenson.dev/en-US/docs/deployment) ([repository copy](./apps/web/content/docs/deployment/index.en-US.mdx)) covers image selection and initialization, with dedicated guides for [Kubernetes and Helm](https://tenson.dev/en-US/docs/deployment/kubernetes) ([Helm chart](./ops/helm/tenson)) and [operations](https://tenson.dev/en-US/docs/deployment/operations) ([backup](./ops/backup.sh) and [restore](./ops/restore.sh)), plus the optional [sandbox gateway](./services/sandbox-gateway/README.md).

## Documentation, Roadmap & ADRs

- [Live documentation](https://tenson.dev/en-US/docs) · Preview locally with `pnpm dev:web`
- [Product Roadmap (#54)](https://github.com/tenson-dev/tenson/issues/54) · [GitHub Milestones](https://github.com/tenson-dev/tenson/milestones)
- [Domain Glossary](./GLOSSARY.md) · [Design System](./DESIGN.md)

<details>
<summary>Architecture Decision Records (39 entries, ADR-0001 through ADR-0040)</summary>

- [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md) · Standalone API & Admin Same-Origin Boundary
- [ADR-0002](./docs/adr/0002-openapi-static-codegen-over-rpc.md) · OpenAPI Static Codegen over RPC
- [ADR-0004](./docs/adr/0004-ltree-org-tree-and-app-layer-datascope.md) · `ltree` Org Tree & Application-Layer Data Scope
- [ADR-0005](./docs/adr/0005-code-owned-permissions-and-static-routes.md) · Code-Owned Permissions & Static Routes
- [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md) · Single-Tenant First with Multi-Tenant Edition
- [ADR-0007](./docs/adr/0007-fumadocs-web-docs-site.md) · Fumadocs Web & Documentation Site
- [ADR-0008](./docs/adr/0008-preference-driven-fullstack-i18n.md) · Preference-Driven Full-Stack Localization
- [ADR-0009](./docs/adr/0009-user-timezone-preferences-and-cron-utc-boundary.md) · User Time Zones and UTC Scheduling
- [ADR-0010](./docs/adr/0010-polymorphic-entity-translations-for-dynamic-data.md) · Entity Translations for Dynamic Data
- [ADR-0011](./docs/adr/0011-native-cookie-session-authn-and-argon2id.md) · Native Cookie Sessions and Argon2id
- [ADR-0012](./docs/adr/0012-code-owned-system-settings-over-system-configs.md) · Code-Owned System Settings and Configuration Overrides
- [ADR-0013](./docs/adr/0013-module-defined-excel-imports-and-exports.md) · Module-Defined Excel Imports and Exports
- [ADR-0014](./docs/adr/0014-module-authorization-for-excel-files.md) · Module Authorization for Export Artifacts and Import Error Reports
- [ADR-0015](./docs/adr/0015-polymorphic-attachment-references.md) · Shared Attachment References and Business Transactions
- [ADR-0016](./docs/adr/0016-source-based-file-retention.md) · File Retention and Cleanup by Source
- [ADR-0017](./docs/adr/0017-file-and-record-authorization.md) · Independent Authorization for Files and Business Records
- [ADR-0018](./docs/adr/0018-cookie-session-origins-and-optional-cors.md) · Cookie Session Origins and Optional API CORS
- [ADR-0019](./docs/adr/0019-user-soft-delete-and-db-runtime-hardening.md) · User Soft Deletion and Database Runtime Hardening
- [ADR-0020](./docs/adr/0020-record-bound-field-encryption-and-blind-index-rotation.md) · Record-Bound Field Encryption and Blind Index Key Rotation
- [ADR-0021](./docs/adr/0021-multi-factor-authentication-and-policy.md) · Multi-Factor Authentication and Policy Enforcement
- [ADR-0022](./docs/adr/0022-log-cold-archive-and-outbound-webhooks.md) · Log Export, Cold Archiving Before Purge and Outbound Webhooks
- [ADR-0023](./docs/adr/0023-user-scoped-agent-memory-in-account-center.md) · User-Scoped Agent Memory in Account Center
- [ADR-0024](./docs/adr/0024-ai-agent-module-and-console-architecture.md) · AI Agent Module, Console Architecture and AI-Only Metering
- [ADR-0025](./docs/adr/0025-agent-model-connections.md) · Shared Credentials for Model Connections
- [ADR-0026](./docs/adr/0026-agent-model-assignments.md) · Model Assignments for Chat, Memory, Evaluation and Attachment Transcription
- [ADR-0027](./docs/adr/0027-optional-agent-model-assignments.md) · Optional Model Assignments Beyond Chat
- [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md) · Business-Agnostic Foundation Boundary
- [ADR-0029](./docs/adr/0029-always-on-agent-and-metering.md) · Always-On AI Agent and AI Metering
- [ADR-0030](./docs/adr/0030-upload-validation-and-scan.md) · Direct Upload Validation and Scan Policy
- [ADR-0031](./docs/adr/0031-credential-lifecycle.md) · Password Lifecycle and Credential Delivery
- [ADR-0032](./docs/adr/0032-bearer-credentials-and-enterprise-sso.md) · Bearer Credentials and Enterprise Single Sign-On
- [ADR-0033](./docs/adr/0033-knowledge-base-multilingual-fts-parent-child-and-parsers.md) · Knowledge Base Multilingual FTS, Parent-Child Sections and Document Parsers
- [ADR-0034](./docs/adr/0034-web-seo-geo-and-indexation-boundaries.md) · Public SEO/GEO Surface and Cross-App Indexation Boundaries
- [ADR-0035](./docs/adr/0035-domain-event-registry-and-webhook-ops.md) · Code-First Domain Event Registry and Outbound Webhook Operations
- [ADR-0036](./docs/adr/0036-native-queue-ops-and-storage-prefix-ownership.md) · Redacted Native BullMQ Queue Operations and Declarative Storage Prefix Ownership
- [ADR-0037](./docs/adr/0037-squash-merge-conventional-commits-and-changelog.md) · Squash-Only Pull Request Merges, Conventional Commits and Changelog Generation
- [ADR-0038](./docs/adr/0038-public-docs-ia-and-writing-standards.md) · Public Documentation Architecture and Writing Standards
- [ADR-0039](./docs/adr/0039-access-diagnosis-and-role-matrix-boundaries.md) · Access Diagnosis and Unified Role/Department Visibility Boundaries
- [ADR-0040](./docs/adr/0040-agent-definition-versioning-and-run-evidence.md) · Agent Definition Versioning, Unified Capability Bindings and Compliance Run Evidence Chain

</details>

## Contributing, Security & License

Read the [contributing guide](./CONTRIBUTING.md) and [Code of Conduct](./CODE_OF_CONDUCT.md) before opening an issue or pull request. Report vulnerabilities privately through the [security policy](./SECURITY.md).

[Changelog](./CHANGELOG.md) · [MIT License](./LICENSE)
