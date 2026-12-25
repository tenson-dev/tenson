# Contributing to Tenson

Thank you for your interest in contributing to **Tenson**! This guide covers our workflow, conventions, and verification gates for both human contributors and AI-assisted pull requests.

## Prerequisites

- **Node.js** 24 LTS (`>= 24.10.0`)
- **pnpm** `11.25.0` (managed via Corepack)
- **Docker** (for local PostgreSQL 17, Redis 7, RustFS, and Testcontainers integration tests)

## Getting Started

1. Fork the repository and clone your fork.
2. Copy `.env.example` to `.env` and install dependencies:

```bash
cp .env.example .env
pnpm install
```

3. Start the local backing services, apply migrations, and seed initial data:

```bash
pnpm infra:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

## Development Conventions

- **Foundation Scope**: **Tenson** is a business-agnostic, general-purpose foundation; upstream pull requests should contribute reusable infrastructure, governance, or declarative extension points rather than vertical business modules or hard-wired external channel stacks (see [ADR-0028](./docs/adr/0028-business-agnostic-foundation-boundary.md)).
- **Domain Glossary**: Follow the canonical terminology in [GLOSSARY.md](./GLOSSARY.md) (**User**, **Session**, **Department**, **Data Scope**, **Authorization Snapshot**, **Scheduled Job**, **Job Log**, etc.).
- **Architecture Decisions**: Review relevant records in [docs/adr/](./docs/adr/) before changing architectural boundaries.
- **Branch Naming**: For repository branches other than `main` and `develop`, use `<type>/<short-description>` (for example `feat/audit-export` or `fix/session-timeout`). External fork pull requests using default or web-editor `patch-*` branches are accepted by CI.
- **Shared Dependencies**: Put shared dependency versions in `pnpm-workspace.yaml` under `catalog:`.
- **OpenAPI Contract**: After changing API routes or Zod schemas, run `pnpm openapi:check` to keep `packages/api-client` in sync.
- **Internationalization**: Keep `zh-CN`, `en-US`, and `ja-JP` catalogs in sync and verified via `pnpm i18n:check`.

## Quality Gates Before Opening a PR

Run the workspace checks locally before pushing:

```bash
pnpm check              # Formatting, type-aware lint, architecture, typecheck, and i18n
pnpm openapi:check      # Verify OpenAPI 3.1 contract and generated SDK have zero drift
pnpm test:unit          # Fast unit, component, architecture, and Plop tests (no Docker)
pnpm test:integration   # API and DB integration tests (requires Docker)
```

## Pull Request Process

1. Open an issue first for substantial features or architectural changes so we can align on scope.
2. Fill out the pull request template with context, testing evidence, and any breaking changes.
3. Ensure all CI jobs pass and address review feedback cleanly.

## Hosting and Release Prerequisites (Maintainers & Forks)

- **Cloudflare Pages** uses native Git integration to publish the docs from `main` independently of release tags. Connect the repository, use its root as the build directory, set `NODE_VERSION=24`, run `pnpm --filter @tenson/web build` and publish `apps/web/.output/public`. The default site URL is `https://tenson.dev`. No public demo URLs are required. Leave `VITE_ADMIN_URL` and `VITE_API_REFERENCE_URL` unset to link to the repository and localized API guide.
- **Release Tag Protection**: Configure a GitHub Tag Ruleset protecting `v*.*.*` against force-updates and deletions so tags remain immutable while `.github/workflows/release.yml` runs (the workflow verifies that the remote tag resolves to the validated commit SHA inside `validate-release` before any external publish job starts, and re-verifies before the GHCR image push and GitHub Release creation). Release tags use SemVer 2.0.0 core + optional prerelease (`vMAJOR.MINOR.PATCH[-PRERELEASE]`, excluding `+build` metadata for OCI/GHCR image tag compatibility).
- **GitHub Code Scanning (CodeQL) & Secret Scanning (Gitleaks)**: Uploading CodeQL SARIF results in `.github/workflows/security.yml` requires GitHub Code Scanning to be enabled on the repository (free on public repositories; GitHub Advanced Security / Code Security on private repositories). Secret scanning runs the open-source Gitleaks CLI container directly with read-only permissions across the full PR commit range (and fetches all remote branches/tags to scan `--log-opts=--all` on scheduled/push runs), so no paid `GITLEAKS_LICENSE` is required on organization repositories.

## Code of Conduct

All contributors are expected to follow our [Code of Conduct](./CODE_OF_CONDUCT.md).
