<div align="center">
  <h1><img src="./apps/admin/public/tenson.svg" alt="Tenson" width="220" /></h1>
  <p><strong>Enterprise-grade RBAC Admin Platform Monorepo built with TanStack Start, Hono &amp; Drizzle</strong></p>
  <p>
    <a href="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml"><img src="https://github.com/tenson-dev/tenson/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://github.com/tenson-dev/tenson/releases"><img src="https://img.shields.io/github/v/release/tenson-dev/tenson?include_prereleases&amp;label=Release" alt="Release" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.10-339933?logo=node.js&logoColor=white" alt="Node.js >= 24.10" />
    <img src="https://img.shields.io/badge/pnpm-11.25-F69220?logo=pnpm&logoColor=white" alt="pnpm 11" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 17" />
    <img src="https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&logoColor=white" alt="OpenAPI 3.1" />
  </p>
  <p>
    <a href="./README.md">简体中文</a> · <strong>English</strong>
  </p>
</div>

---

**Tenson** is a **business-agnostic, general-purpose enterprise admin and AI Agent development foundation**. It provides a **hierarchical organization tree**, **dynamic role-based permissions**, **five-level row-level Data Scope isolation**, **Session governance**, and an **extensible AI Agent runtime**, connected through a static OpenAPI contract so teams can build any vertical business application on top without core drift.

## Key Features

### Organization & Access Control

- **PostgreSQL `ltree` Org Tree**: GiST-indexed department hierarchy supporting fast ancestor/subtree queries and structural moves at any depth.
- **Code-Owned RBAC Catalog**: Centralized `PERMISSION_CATALOG` and static route guards keep backend enforcement and frontend visibility in sync.
- **5-Level Row-Level Data Scope**: Unified `buildDataScopeFilter` enforces data isolation across _All_, _Own Department_, _Department & Subtree_, _Custom Departments_, and _Self Only_.

### Authentication, Encryption & API Security

- **Native Cookie Sessions and Argon2id**. Hono OpenAPI exposes sign-in, sign-out, and password recovery. PostgreSQL manages **Sessions** with immediate revocation and **Impersonation**.
- **Field-Level Encryption & Blind Indexes**: Sensitive fields (e.g. phone numbers) are encrypted with AES-256-GCM and paired with blind indexes for exact lookup and masked display.
- **Dual-Layer Audit & API Defenses**: Automatic diff-based audit logging, tiered Redis rate limiting, and request idempotency guards.

### Contract-First Full-Stack Experience

- **OpenAPI 3.1 Static Contract**: `apps/api` uses Hono + `@hono/zod-openapi` with interactive Scalar documentation at `/reference`.
- **Type-Safe Generated SDK**: `packages/api-client` generates an `openapi-fetch` + React Query client verified against schema drift via `pnpm openapi:check`.
- **Modern Admin & Content Modules**: `apps/admin` runs on TanStack Start + React 19 + Tailwind CSS v4 + shadcn/ui, with Redis-cached dictionaries/system configs and Tiptap 3 JSON announcements.

### Admin Workspace & Operations

- **Profile and regional preferences** let Users edit their profile, change their password, and manage signed-in devices. The admin console and API support Simplified Chinese, US English, and Japanese. Users can save their **Locale** and **Time Zone** for interface text, date filters, and export formatting.
- **Table views** retain column visibility, order, width, and row density per **User** and table in the current browser.
- **File and Excel workflows** support direct uploads and downloads through S3 presigned URLs, validated bulk **User** imports, and filtered or cross-page selected Excel exports. BullMQ runs large exports asynchronously as **Export Jobs**. See [Add Excel to a business list](./apps/web/content/docs/excel-import-export.en-US.mdx).
- **Scheduled Jobs and realtime events** let operators configure and manually trigger jobs and review their **Job Logs**. SSE delivers notifications for published **Notices**, completed exports, and revoked **Sessions**.
- **Operations monitoring** shows active **Sessions**, server status, and Redis cache metrics. The API provides structured Pino logs and OpenTelemetry tracing. Both the API and admin console support Sentry error monitoring.

### Engineering & Documentation

- **Fast Tooling**: pnpm 11 Catalog, Turborepo, type-aware Oxlint, Oxfmt, Vitest (including Testcontainers integration tests), and Lefthook.
- **Dedicated Docs Site**: `apps/web` is powered by Fumadocs (TanStack Start + MDX) with static prerendering, offline full-text search, and `/llms.txt`.
- **Production Container Stack**: Docker Compose production overlay with Caddy automatic HTTPS and same-origin proxying, keeping backing services isolated on an internal network.

## Architecture

```mermaid
flowchart LR
  Browser["Browser"] -->|HTTPS / Same-Origin| Proxy["Caddy / Dev Proxy"]
  Proxy -->|"/"| Admin["apps/admin<br/>TanStack Start :3000"]
  Proxy -->|"/api/*"| Api["apps/api<br/>Hono OpenAPI :3001"]
  Admin -. "openapi-fetch + React Query<br/>(packages/api-client)" .-> Proxy
  Api --> PG["PostgreSQL 17<br/>Session / ltree / Drizzle"]
  Api --> Redis["Redis 7<br/>Authorization Snapshot / Cache / Rate Limit"]
  Api --> RustFS["RustFS (S3)<br/>Object Storage"]
```

- **Same-Origin Boundary**: `apps/admin` talks to `apps/api` through a same-origin `/api` proxy, avoiding cross-site cookie complexity (see [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md)).
- **Single-Tenant First**: The core platform keeps a clean single-tenant data model before evolving into a multi-tenant SaaS edition as a dedicated phase (see [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md)).
- **Business-Agnostic Foundation Boundary**: Core stays focused on cross-cutting infrastructure, governance, and declarative extension points rather than vertical business logic or hard-wired external channels (see [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md)).

## Workspace Layout

Tenson is an independently maintained open-source project. The root package is `tenson`. Each workspace uses `@tenson/<directory-name>`, such as `@tenson/admin` or `@tenson/ui`.

| Path                  | Port   | Description                                                                                                                |
| :-------------------- | :----- | :------------------------------------------------------------------------------------------------------------------------- |
| `apps/admin`          | `3000` | TanStack Start enterprise admin console (proxies backend requests via same-origin `/api`)                                  |
| `apps/api`            | `3001` | Standalone Hono OpenAPI authentication and business API with native **Session** management and Scalar docs at `/reference` |
| `apps/web`            | `3002` | Fumadocs (TanStack Start + MDX) marketing & docs site with offline search and `/llms.txt`                                  |
| `packages/shared`     | —      | Shared Zod v4 schemas, error codes, `PERMISSION_CATALOG`, `DataScope`, masking, and Tiptap AST validation                  |
| `packages/db`         | —      | Drizzle ORM schema, migrations, PostgreSQL `ltree`/`jsonb`, AES-256-GCM encryption, and Data Scope helpers                 |
| `packages/api-client` | —      | Statically generated `openapi-fetch` + React Query SDK from OpenAPI 3.1                                                    |
| `packages/ui`         | —      | Shared shadcn/ui and Tiptap 3 component library for `apps/admin`                                                           |
| `packages/metering`   | —      | Server-side quota guard and usage event contracts                                                                          |
| `packages/agent`      | —      | Agent runtime, client and UI entry points, and built-in SOPs                                                               |
| `tooling/plop`        | —      | Full-stack module generator                                                                                                |
| `tooling/tsconfig`    | —      | Shared TypeScript configuration                                                                                            |
| `docker/`             | —      | PostgreSQL init scripts and production Caddyfile                                                                           |
| `docs/adr/`           | —      | Architecture Decision Records (ADR-0001 ~ ADR-0032)                                                                        |
| `GLOSSARY.md`         | —      | Shared domain terminology glossary                                                                                         |

## Copilot and metering

AI Agent and AI Metering are always mounted. The sidebar and command palette show entries based on `agent:*` Permissions. Copilot requires `agent:chat` and is unavailable during Impersonation. Turn off `agent.chatEnabled` to pause new chat generation without restarting the API. AI usage is recorded by default. Only explicit quota rules can trigger a quota rejection.

In **AI Agent → Model Management**, add a service configuration and enable a language model. Open **Agent Settings → Model assignments** (`/agent/settings`) to select the default chat model and optionally enable memory, evaluation and attachment transcription. Viewing requires `agent:setting:read` and saving requires `agent:setting:update`. New requests use the saved choices immediately. When the embedding model changes, the next use of memory re-embeds the original text and may incur charges. Users can ask Copilot to forget a memory or delete it in Account Center. The API encrypts model credentials. Keep them out of `VITE_*` variables.

Run `pnpm exec intent list` at the repository root, then `pnpm exec intent load @tanstack/ai#ai-core` for the installed SDK guide. Follow the [development guide](./.agents/skills/agent-tool-metering/SKILL.md) for tools and quotas. Runtime SOPs live in `packages/agent/skills/` and ship with the API image.

## Quick Start

### Prerequisites

- **Node.js** 24 LTS (`>= 24.10.0`)
- **pnpm** `11.25.0` (Corepack recommended)
- **Docker** (for PostgreSQL 17, Redis 7, and RustFS)
- **FFmpeg** Put `ffmpeg` and `ffprobe` on the local Worker’s PATH for audio and video processing and related integration and browser tests. The release image includes both.

### Local Development

```bash
# 1. Copy environment variables and install dependencies
cp .env.example .env
pnpm install

# 2. Start local infrastructure (PostgreSQL 17 + Redis 7 + RustFS)
pnpm infra:up

# 3. Run database migrations and seed data
pnpm db:migrate
pnpm db:seed

# 4. Start API (3001) + Admin (3000)
pnpm dev
```

`pnpm infra:up` creates a private local RustFS bucket and configures CORS for presigned uploads (`PUT`) and previews (`GET`) from the `APP_URL` origin. The API uses `S3_ENDPOINT`. Browser URLs use `S3_PUBLIC_ENDPOINT` when set and `S3_ENDPOINT` otherwise. After changing the admin URL, rerun `pnpm infra:up` to replace the local bucket's CORS rules while keeping its objects.

`pnpm infra:up` starts the [Mailpit inbox](http://127.0.0.1:18025). New development environments use SMTP at `127.0.0.1:11025`. Messages stay local. For an existing setup copy the mail settings from `.env.example` and restart API and Worker.

Examples are off by default. Set both `ENABLE_DEMO_MODULES=true` and `VITE_ENABLE_DEMO_MODULES=true` in the local `.env`, run `pnpm db:migrate` and `pnpm db:seed` in order, then restart API, Worker and Admin. Production images omit the examples by default.

After signing in, open **Record attachments example** (`/examples/attachments`) from `/components`. Search for the record number in `/system/files`. See the [attachment guide](./apps/web/content/docs/files-and-attachments.en-US.mdx#run-the-attachment-example) for field rules, permissions, transactional saves and cleanup checks.

> [!TIP]
> Run `pnpm dev:web` to start the docs site on its own, or `pnpm dev:all` to launch Admin, API, and Web together.

### Local Endpoints

| Service                      | URL                              | Notes                                         |
| :--------------------------- | :------------------------------- | :-------------------------------------------- |
| Admin Console (`apps/admin`) | http://localhost:3000            | Enterprise admin dashboard                    |
| API Reference (`apps/api`)   | http://localhost:3001/reference  | Scalar OpenAPI 3.1 interactive docs           |
| Docs Site (`apps/web`)       | http://localhost:3002/en-US/docs | Full architecture and developer documentation |
| RustFS Console               | http://localhost:9001            | Local S3-compatible object storage UI         |

> [!NOTE]
> After seeding a fresh local development database, the default **Super Admin** has username `admin` and password `Aa123456!`.

## Common Commands

```bash
# Development & Build
pnpm dev                # Start API (3001) + Admin (3000)
pnpm dev:web            # Start the project website and docs (3002)
pnpm dev:all            # Start all workspace apps
pnpm build              # Build all workspaces, including the prerendered docs site
pnpm gen:module         # Open the business module generator

# Database
pnpm db:generate        # Generate Drizzle migrations from schema
pnpm db:migrate         # Apply database migrations
pnpm db:seed            # Seed system data and sync the Permission catalog

# Quality Gates & Contract Checks
pnpm check              # Check formatting, type-aware lint, architecture, TypeScript, and translations
pnpm architecture:check # Run repository and app architecture tests without Docker
pnpm i18n:check         # Validate translation keys and ICU placeholders across all three locales
pnpm openapi:sync       # Regenerate the OpenAPI 3.1 SDK
pnpm openapi:check      # Check the OpenAPI contract and generated SDK for drift
```

### Choosing a test command

| Command from the repository root | What it checks                                                                            | Prerequisites                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm test:unit`                 | Rules, components, app behavior, architecture, the catalog checker and the Plop generator | No Docker or prebuilt Admin or Web app required                                                |
| `pnpm test:integration`          | API and DB behavior against real services                                                 | Docker. Testcontainers starts PostgreSQL, Redis and RustFS as needed                           |
| `pnpm test`                      | Both the unit and integration suites, including repository and tooling checks             | Docker                                                                                         |
| `pnpm test:build`                | Admin production server and client bundles, prerendered Web pages and the search index    | Run `pnpm build` first. Missing artifacts fail the checks                                      |
| `pnpm test:e2e`                  | Playwright browser flows                                                                  | Chromium, same-origin API and Admin, a migrated and seeded database, Redis, RustFS and Mailpit |
| `pnpm test:scaffold-e2e`         | Generate modules and check compilation, translations, tests and architecture              | Run in isolation. The generator temporarily changes the working tree and restores it afterward |

Keep Vitest tests in each workspace’s `tests` directory alongside `src`, grouped by feature. Cross-workspace checks live in `tests/architecture` at the repository root. Browser flows live in `e2e`. For example, table rendering belongs in `packages/ui/tests/blocks/data-table`, view storage for each **User** in `apps/admin/tests/lib`, and persistence across reloads in `e2e/table-view-preferences.spec.ts`.

Run the browser suite against a disposable database, Redis and private storage. Export `DATABASE_URL` and `E2E_ISOLATED_DATABASE=true` for the test API and Playwright. Run `pnpm db:migrate` and `pnpm db:seed`, then start `pnpm --filter @tenson/api dev:e2e` and `pnpm --filter @tenson/admin dev` separately. The isolated test API creates a local model connection and uses a fake chat adapter. Run `pnpm test:e2e` for the full suite or `pnpm test:e2e e2e/agent.spec.ts` for Copilot.

To verify uploads to a fresh bucket, start the admin in an isolated local Compose environment. This test uploads two files, reruns `rustfs-init` for the current Compose project, uploads a third file and checks the downloaded bytes and anonymous access restrictions. Enable it only when the test target uses this project's private bucket.

```bash
pnpm exec playwright install chromium
E2E_RUSTFS_REINIT=1 pnpm test:e2e e2e/rustfs-upload.spec.ts
```

<details>
<summary>Adding shadcn/ui components to <code>@tenson/ui</code></summary>

`@tenson/ui` is scoped to `apps/admin` (`apps/web` uses `fumadocs-ui` independently without sharing `@tenson/ui` theme tokens). Add new components using `apps/admin` as the context:

```bash
pnpm dlx shadcn@latest add button -c apps/admin
```

Generated components are placed in `packages/ui/src/components` and imported in `apps/admin` as:

```tsx
import { Button } from "@tenson/ui/components/button";
```

</details>

## Production Deployment

The production Docker Compose stack serves the admin console over HTTPS through Caddy, which proxies `/api` requests on the same origin. PostgreSQL, Redis, and the bundled RustFS run on the internal Docker network. The project website and docs deploy independently as a static site. See the [deployment guide](./apps/web/content/docs/deployment.en-US.mdx).

### 1. Configure the production environment

Create a production `.env.production` from `.env.production.example` at the repository root and point `APP_DOMAIN` at the deployment host. With the default configuration, Caddy serves traffic on host ports `80` and `443`. For an existing deployment, set `COMPOSE_PROJECT_NAME` to its current production project name to keep using the existing data volumes.

| Environment variables                     | Configuration                                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_DOMAIN`, `APP_URL`                   | The admin hostname and its public HTTPS URL, such as `admin.example.com` and `https://admin.example.com`.                                                                      |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD`     | Production passwords for the Compose services. If you set `DATABASE_URL` or `REDIS_URL` explicitly, use container-reachable addresses and credentials that match the services. |
| `AUTH_SECRET`                             | A random value of at least 32 characters used to derive **Session** and password reset credential hashes.                                                                      |
| `FIELD_ENCRYPTION_KEY`, `BLIND_INDEX_KEY` | Separate random 64-character hexadecimal values for field encryption and blind indexes.                                                                                        |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY`          | Production credentials for object storage.                                                                                                                                     |

Set `S3_ENDPOINT` to the private S3 endpoint. To run bundled RustFS, set `COMPOSE_PROFILES=rustfs` and `S3_ENDPOINT=http://rustfs:9000`. The bundled RustFS endpoint `http://rustfs:9000` is private to Compose. Set `S3_PUBLIC_ENDPOINT` to a separate HTTPS hostname pointing to Caddy. Caddy serves the dedicated object storage site and preserves the signed host, path and query. Bucket CORS must allow `PUT` and `GET` from `APP_URL` with `Content-Type` and `If-None-Match`. Set `CLAMAV_HOST` and `CLAMAV_PORT` (default 3310) on the API and Worker to enable asynchronous scans. Before upgrading, review [validation and scanning](apps/web/content/docs/files-and-attachments.en-US.mdx).

### 2. Build images and migrate the database

Run the standalone migration against the PostgreSQL 17 primary before starting the API and Worker. Provision `ltree` and `vector` on external databases. For existing deployments, see [Upgrades and migrations](./apps/web/content/docs/upgrade-and-migrations.en-US.mdx).

Compose builds the source as `ghcr.io/tenson-dev/tenson-api:0.1.0` and `ghcr.io/tenson-dev/tenson-admin:0.1.0` by default. The API, Worker, and migration job share the API image. To use images from a [GitHub Release](https://github.com/tenson-dev/tenson/releases), set `API_IMAGE` and `ADMIN_IMAGE` to matching published tags in `.env.production`, then run `docker compose --env-file .env.production -f docker-compose.prod.yml pull api admin` in place of the build command.

```bash
pnpm prod:config
docker compose --env-file .env.production -f docker-compose.prod.yml build api admin
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm migrate
```

### 3. Initialize the first Super Admin

Before initial setup export a real administrator address in `SEED_SUPER_ADMIN_EMAIL` and a strong password in `SEED_SUPER_ADMIN_PASSWORD`. The default username is `admin`. Rerun Seed when permissions change. Existing passwords are preserved.

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps \
  --env SEED_SUPER_ADMIN_EMAIL --env SEED_SUPER_ADMIN_PASSWORD \
  api node --conditions=production --enable-source-maps apps/api/dist/scripts/seed.js
```

Configure SMTP or Resend in `.env.production` and restart the API and Worker. Without email, users can ask an administrator to reset their password. For a Super Admin, run this command in a private interactive terminal on the server, replacing `admin` with the username. Open the single-use link within 30 minutes. Never share or log it. A reset revokes existing sessions and preserves MFA.

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps api node --conditions=production apps/api/dist/scripts/recover-admin.js admin
```

For a custom HTTPS port keep `APP_DOMAIN` hostname-only. Include the published `CADDY_HTTPS_PORT` in both `APP_URL` and `S3_PUBLIC_ENDPOINT`. Caddy listens on 443 internally. Rerun `rustfs-init` to update bucket CORS after changing origins.

### 4. Start and verify the stack

```bash
pnpm prod:up
```

Sign in at `APP_URL` and check `/livez` and `/readyz` on the same origin. Compose starts a dedicated Worker by default. Use `pnpm prod:down` to stop the production stack.

## Documentation & ADRs

- **Documentation Site**: Run `pnpm dev:web` and visit http://localhost:3002/en-US/docs for in-depth guides covering setup, auth & sessions, org tree & RBAC / Data Scope, system config & notices, and audit & API security.
- **Product Roadmap**: [Product Roadmap (#54)](https://github.com/tenson-dev/tenson/issues/54) · [GitHub Milestones](https://github.com/tenson-dev/tenson/milestones) (tracks core governance, admin UX, developer experience, ops/multi-tenancy, and AI Agent milestones)
- **Domain Glossary**: [GLOSSARY.md](./GLOSSARY.md)
- **Architecture Decision Records (ADRs)**:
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

## Contributing, Security & License

- **Contributing**: Issues and pull requests are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for local setup, conventions, and verification gates, and follow our [Code of Conduct](./CODE_OF_CONDUCT.md).
- **Security**: Do not report security vulnerabilities in public issues. Follow the private disclosure process in [SECURITY.md](./SECURITY.md).
- **Changelog**: Release notes and notable changes are tracked in [CHANGELOG.md](./CHANGELOG.md).
- **License**: Released under the [MIT License](./LICENSE).
