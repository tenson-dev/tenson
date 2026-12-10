<div align="center">
  <img src="./apps/web/public/favicon.svg" alt="TanStack Admin" width="64" height="64" />
  <h1>TanStack Admin</h1>
  <p><strong>Enterprise-grade RBAC Admin Platform Monorepo built with TanStack Start, Hono &amp; Drizzle</strong></p>
  <p>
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

**TanStack Admin** is an enterprise RBAC admin platform monorepo built around a **hierarchical organization tree**, **dynamic role-based permissions**, **5-level row-level Data Scope isolation**, and **governed sessions** — combining end-to-end type safety, drift-free OpenAPI contracts, and production-ready Docker orchestration.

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

## Workspace Layout

| Path                  | Port   | Description                                                                                                                |
| :-------------------- | :----- | :------------------------------------------------------------------------------------------------------------------------- |
| `apps/admin`          | `3000` | TanStack Start enterprise admin console (proxies backend requests via same-origin `/api`)                                  |
| `apps/api`            | `3001` | Standalone Hono OpenAPI authentication and business API with native **Session** management and Scalar docs at `/reference` |
| `apps/web`            | `3002` | Fumadocs (TanStack Start + MDX) marketing & docs site with offline search and `/llms.txt`                                  |
| `packages/shared`     | —      | Shared Zod v4 schemas, error codes, `PERMISSION_CATALOG`, `DataScope`, masking, and Tiptap AST validation                  |
| `packages/db`         | —      | Drizzle ORM schema, migrations, PostgreSQL `ltree`/`jsonb`, AES-256-GCM encryption, and Data Scope helpers                 |
| `packages/api-client` | —      | Statically generated `openapi-fetch` + React Query SDK from OpenAPI 3.1                                                    |
| `packages/ui`         | —      | Shared shadcn/ui and Tiptap 3 component library for `apps/admin`                                                           |
| `docker/`             | —      | PostgreSQL init scripts and production Caddyfile                                                                           |
| `docs/adr/`           | —      | Architecture Decision Records (ADR-0001 ~ ADR-0011)                                                                        |
| `GLOSSARY.md`         | —      | Shared domain terminology glossary                                                                                         |

## Quick Start

### Prerequisites

- **Node.js** 24 LTS (`>= 24.10.0`)
- **pnpm** `11.25.0` (Corepack recommended)
- **Docker** (for PostgreSQL 17, Redis 7, and RustFS)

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

> [!TIP]
> Run `pnpm dev:web` to start the docs site on its own, or `pnpm dev:all` to launch Admin, API, and Web together.

### Local Endpoints

| Service                      | URL                             | Notes                                         |
| :--------------------------- | :------------------------------ | :-------------------------------------------- |
| Admin Console (`apps/admin`) | http://localhost:3000           | Enterprise admin dashboard                    |
| API Reference (`apps/api`)   | http://localhost:3001/reference | Scalar OpenAPI 3.1 interactive docs           |
| Docs Site (`apps/web`)       | http://localhost:3002/docs      | Full architecture and developer documentation |
| RustFS Console               | http://localhost:9001           | Local S3-compatible object storage UI         |

> [!NOTE]
> After seeding a fresh local development database, the default **Super Admin** has username `admin` and password `Aa123456!`.

## Upgrading an existing local database

Migration `0017` preserves existing **Users**, **Role** bindings, and business data. Legacy passwords, **Sessions**, and password reset links expire at cutover. Fill in any missing login usernames before migrating.

Before starting the upgraded API, set `AUTH_SECRET` to at least 32 characters in your existing `.env` and set `APP_URL` to the admin address used in the browser. The seed command preserves existing passwords. To regain administrator access through email recovery, enable local SMTP such as Mailpit and request a reset for the administrator's saved email address.

## Common Commands

```bash
# Development & Build
pnpm dev            # Start API (3001) + Admin (3000)
pnpm dev:web        # Start marketing & docs site (3002)
pnpm dev:all        # Start all workspace apps
pnpm build          # Build all workspaces (including apps/web static prerender)

# Database
pnpm db:generate    # Generate Drizzle migrations from schema
pnpm db:migrate     # Apply database migrations
pnpm db:seed        # Seed initial data

# Quality Gates & Contract Checks
pnpm check          # Oxfmt check + type-aware Oxlint + full workspace TypeScript check
pnpm test           # Unit tests and Testcontainers integration tests
pnpm openapi:sync   # Regenerate OpenAPI 3.1 static SDK
pnpm openapi:check  # Verify OpenAPI 3.1 contract and generated SDK have no drift
```

<details>
<summary>Adding shadcn/ui components to <code>@workspace/ui</code></summary>

`@workspace/ui` is scoped to `apps/admin` (`apps/web` uses `fumadocs-ui` independently without sharing `@workspace/ui` theme tokens). Add new components using `apps/admin` as the context:

```bash
pnpm dlx shadcn@latest add button -c apps/admin
```

Generated components are placed in `packages/ui/src/components` and imported in `apps/admin` as:

```tsx
import { Button } from "@workspace/ui/components/button";
```

</details>

## Production Deployment

A production Docker Compose overlay with Caddy is included. It intentionally omits `docker-compose.override.yml` so PostgreSQL, Redis, and RustFS remain private on the internal Docker network while Caddy manages edge TLS and same-origin routing:

```bash
pnpm prod:config    # Validate merged production compose config
pnpm prod:up        # Start production stack
pnpm prod:down      # Stop production stack
```

> [!IMPORTANT]
> Before deploying to production, configure strong secrets in `.env` or your deployment environment: `AUTH_SECRET`, `FIELD_ENCRYPTION_KEY`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and PostgreSQL/Redis credentials.

## Documentation & ADRs

- **Documentation Site**: Run `pnpm dev:web` and visit http://localhost:3002/docs for in-depth guides covering setup, auth & sessions, org tree & RBAC / Data Scope, system config & notices, and audit & API security.
- **Domain Glossary**: [GLOSSARY.md](./GLOSSARY.md)
- **Architecture Decision Records (ADRs)**:
  - [ADR-0001](./docs/adr/0001-standalone-api-and-admin-boundary.md): Standalone API & Admin Same-Origin Boundary
  - [ADR-0002](./docs/adr/0002-openapi-static-codegen-over-rpc.md): OpenAPI Static Codegen over RPC
  - [ADR-0004](./docs/adr/0004-ltree-org-tree-and-app-layer-datascope.md): `ltree` Org Tree & Application-Layer Data Scope
  - [ADR-0005](./docs/adr/0005-code-owned-permissions-and-static-routes.md): Code-Owned Permissions & Static Routes
  - [ADR-0006](./docs/adr/0006-single-tenant-first-with-multi-tenant-edition.md): Single-Tenant First with Multi-Tenant Edition
  - [ADR-0007](./docs/adr/0007-fumadocs-web-docs-site.md): Fumadocs Web & Documentation Site
  - [ADR-0011](./docs/adr/0011-native-cookie-session-authn-and-argon2id.md): Native Cookie Sessions and Argon2id
