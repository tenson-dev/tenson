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
- **Commit Messages & PR Titles (Conventional Commits)**: All pull request titles (enforced by `.github/workflows/pr-title.yml`) and local commits (enforced by Lefthook `commit-msg` via `tooling/check-commit.ts`) must follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/): `<type>(<scope>): <description>` or `<type>(<scope>)!: <description>` for breaking changes (max 120 characters, no trailing period).
  - Allowed types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
  - Scope is optional and uses lowercase identifiers (comma-separated scopes such as `feat(api,admin): ...` are supported). Common scopes include `api`, `admin`, `web`, `db`, `ui`, `agent`, `knowledge`, `metering`, `shared`, `plop`, `deps`, `docker`, `adr`, `docs`, `release`.
- **Shared Dependencies**: Put shared dependency versions in `pnpm-workspace.yaml` under `catalog:`.
- **Database Migrations (Single Migration per PR & Immutability)**: Enforced by `.github/workflows/pr-migrations.yml` (`Database Migration Guard`) via `tooling/check-migrations.ts` and `pnpm db:check`:
  - **Never modify, rename, or delete** historical SQL files (`packages/db/drizzle/*.sql`), snapshots (`packages/db/drizzle/meta/*_snapshot.json`), or existing entries in `packages/db/drizzle/meta/_journal.json` that already exist on the target branch.
  - **Keep each PR to at most one new migration file**: if iterative local development or a rebase conflict against `develop` produced multiple migration files, remove your branch's newly added `*.sql` and `meta/*_snapshot.json` files, restore `meta/_journal.json` from the target branch, run `pnpm db:generate` once against your final schema, and verify with `pnpm db:check` (or `node tooling/check-migrations.ts --base origin/develop`).
  - **Explicit exception**: when PostgreSQL transaction boundaries genuinely require separate files (for example separating transactional DDL from `CREATE/DROP INDEX CONCURRENTLY`, or following `ALTER TYPE ... ADD VALUE` with data backfills), explain why in the PR description and ask a maintainer to apply the `allow-multiple-migrations` label.
- **OpenAPI Contract**: After changing API routes or Zod schemas, run `pnpm openapi:check` to keep `packages/api-client` in sync.
- **Internationalization**: Keep `zh-CN`, `en-US`, and `ja-JP` catalogs in sync and verified via `pnpm i18n:check`.

## Quality Gates Before Opening a PR

Run the workspace checks locally before pushing:

```bash
pnpm check              # Formatting, type-aware lint, architecture, typecheck, and i18n
pnpm db:check           # Verify Drizzle migration journal/snapshot consistency
pnpm openapi:check      # Verify OpenAPI 3.1 contract and generated SDK have zero drift
pnpm test:unit          # Fast unit, component, architecture, and Plop tests (no Docker)
pnpm test:integration   # API and DB integration tests (requires Docker)
pnpm test:build         # Check Admin and website artifacts after pnpm build
pnpm test:e2e           # Run Playwright with Chromium in an isolated test environment
pnpm test:scaffold-e2e  # Run separately because generation temporarily changes the worktree
```

[CI](./.github/workflows/ci.yml) detects changed paths and runs the relevant quality gates, scaffold checks, unit and integration tests, browser tests and Docker image builds. A separate job handles Sentry source maps.

## Pull Request Process

1. Open an issue first for substantial features or architectural changes so we can align on scope before writing code. Keep each PR focused on a single cohesive change without unrelated refactors or formatting churn.
2. AI-assisted pull requests are welcome, provided you understand every changed line, verify behavior locally, fold iterative database migrations into a single script, and take ownership of review feedback.
3. Title your PR using Conventional Commits (`<type>(<scope>): <description>` or `<type>(<scope>)!: <description>`). All PRs are merged via **Squash Merge** using the PR title as the commit subject (blank commit body) and source branches are deleted automatically on merge.
4. Fill out the pull request template with context, testing evidence, and any breaking changes.
5. Ensure all required CI checks (`Conventional PR Title`, `Database Migration Guard`, `Quality Gates & Scaffold Tests`, security scans, and tests) pass and address review feedback cleanly.

## Hosting and Release Prerequisites (Maintainers & Forks)

- **Branch Rulesets & Merge Policy**: Protect both `main` and `develop` with GitHub Branch Rulesets (block deletion, block force pushes, require linear history, require squash-only PRs and required status checks, with Repository Admin bypass on `main`/`develop` so releases continue syncing `develop → main` via local `git merge --ff-only develop` instead of squashing `develop` through a PR). See [ADR-0037](./docs/adr/0037-squash-merge-conventional-commits-and-changelog.md).
- **Changelog Generation**: Run `pnpm changelog:generate` (or `pnpm changelog:generate --write`) to draft `CHANGELOG.md` entries under `## [Unreleased]` from the Squash-merged Conventional Commits since the previous `v*.*.*` tag (pass `--include-all` to also inspect maintenance commits). Review and polish the draft before cutting a release tag.

- **Cloudflare Pages** uses native Git integration to publish the docs from `main` independently of release tags. Connect the repository, use its root as the build directory, set `NODE_VERSION=24`, run `pnpm --filter @tenson/web build` and publish `apps/web/.output/public`. The default site URL is `https://tenson.dev`. No public demo URLs are required. Leave `VITE_ADMIN_URL` and `VITE_API_REFERENCE_URL` unset to link to the repository and localized API guide.
- **Release Tag Protection**: Configure a GitHub Tag Ruleset protecting `v*.*.*` against force-updates and deletions so tags remain immutable while `.github/workflows/release.yml` runs (the workflow verifies that the remote tag resolves to the validated commit SHA inside `validate-release` before any external publish job starts, and re-verifies before the GHCR image push and GitHub Release creation). Release tags use SemVer 2.0.0 core + optional prerelease (`vMAJOR.MINOR.PATCH[-PRERELEASE]`, excluding `+build` metadata for OCI/GHCR image tag compatibility).
- **GitHub Code Scanning (CodeQL) & Secret Scanning (Gitleaks)**: Uploading CodeQL SARIF results in `.github/workflows/security.yml` requires GitHub Code Scanning to be enabled on the repository (free on public repositories; GitHub Advanced Security / Code Security on private repositories). Secret scanning runs the open-source Gitleaks CLI container directly with read-only permissions across the full PR commit range (and fetches all remote branches/tags to scan `--log-opts=--all` on scheduled/push runs), so no paid `GITLEAKS_LICENSE` is required on organization repositories.

## Code of Conduct

All contributors are expected to follow our [Code of Conduct](./CODE_OF_CONDUCT.md).
