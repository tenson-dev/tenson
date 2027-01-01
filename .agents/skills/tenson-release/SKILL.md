---
name: tenson-release
description: >-
  End-to-end release engineering workflow for Tenson. Use whenever the user asks whether the
  repository is ready to release, wants to cut or tag a new SemVer release (vX.Y.Z or prerelease),
  bump versions and CHANGELOG, run pre-release quality/integration/Gitleaks gates, verify public
  CI/Security/GHCR on main, or refresh release showcase screenshots, demo GIFs, and GitHub Social
  Preview assets.
---

# Tenson Release Workflow

Execute a Tenson release in six ordered stages. Each stage ends on an observable completion criterion; finish the current gate before advancing.

- For exact version-alignment file paths and verification commands, read [`references/release-checklist.md`](references/release-checklist.md).
- For refreshing `docs/assets/` screenshots, the Copilot HITL demo GIF, or the `1280×640` Social Preview (only needed on major UI changes or by request), read [`references/showcase-visuals.md`](references/showcase-visuals.md).

## Stage 1 — Pre-Release Readiness Audit

Inspect the repository before touching version numbers:

1. Compare commits since the previous `v*.*.*` tag on `main` (`git log "$(git describe --tags --abbrev=0)"..main --oneline`) and working-tree cleanliness (`git status --short`).
2. Check for release blockers:
   - Production security headers vs. live browser features (e.g., `Permissions-Policy` in `apps/admin/server.mjs` and `docker/caddy/Caddyfile.prod` must keep `microphone=(self)` for voice dictation while `apps/api/src/app.ts` keeps `microphone=()`).
   - Unpinned container image tags in `docker-compose.prod.yml` (keep `pgvector/pgvector:1.0.0-pg17` or an explicitly pinned successor).
   - Duplicate ADR numbers in `docs/adr/`, stale ADR indexes in trilingual READMEs, or shipped `.scratch/` specs still marked `draft` / `ready-for-agent` (leave deferred `10-multi-tenant-saas-edition` and `wontfix` items untouched).
   - Trilingual doc drift across `apps/web/content/docs/{*.mdx,*.en-US.mdx,*.ja-JP.mdx}`.
   - Code markers (`TODO`, `FIXME`, `HACK`, `WIP`) and skipped unit/integration tests.

**Done when**: Every blocker is listed and resolved (or explicitly deferred with user sign-off).

## Stage 2 — Version Bump, Changelog & Deployment Alignment

Read [`references/release-checklist.md`](references/release-checklist.md) and align every release artifact to the target SemVer `X.Y.Z` (strict SemVer 2.0.0 core + optional prerelease; omit `+build` metadata for OCI/GHCR tag compatibility):

1. Update `"version"` in all 12 workspace `package.json` manifests (enforced by `tests/architecture/oss-readiness.test.ts`).
2. Generate the release notes draft from Squash-merged Conventional Commits via `pnpm changelog:generate --write` (use `--include-all` to inspect maintenance commits if needed), review/polish the `## [Unreleased]` items in `CHANGELOG.md`, and move them into `## [X.Y.Z] - YYYY-MM-DD`, leaving an empty `## [Unreleased]` heading at the top.
3. Update default image tags and chart `appVersion` across `docker-compose.prod.yml`, `.env.production.example`, `ops/helm/tenson/{Chart,values}.yaml`, `README*.md`, and `apps/web/content/docs/deployment*.mdx`.
4. Validate release metadata against a temporary notes path so no `release-notes.md` is left untracked in the repo:
   ```bash
   TMP_NOTES=$(mktemp /tmp/tenson-release-notes.XXXXXX.md)
   TAG=vX.Y.Z RELEASE_NOTES_PATH="$TMP_NOTES" node tooling/validate-release.ts
   rm -f "$TMP_NOTES"
   ```

**Done when**: `tooling/validate-release.ts` exits `0` for `vX.Y.Z`, zero stale previous-version image refs remain, and `git status` shows no temp artifacts.

## Stage 3 — Local Full Quality, Integration & Security Gates

Run the full pre-release gate suite on the host (on macOS with OrbStack, export `DOCKER_HOST=unix://${HOME}/.orbstack/run/docker.sock` for Testcontainers and Docker):

1. `pnpm check` (`format:check`, type-aware `lint`, `architecture:check`, `typecheck`, `i18n:check`).
2. `pnpm openapi:check` (zero SDK drift).
3. `pnpm build` and `pnpm test:build --concurrency=1` (Admin SSR/bundles + Web prerendered output & `_headers`).
4. `pnpm test:unit` and `pnpm test:integration --concurrency=1`.
5. Validate `docker-compose.prod.yml` (default + `--profile rustfs --profile migrate --profile ai-obs`) with fixture env vars.
6. Run the pinned Gitleaks full-history scan matching `.github/workflows/security.yml` before pushing `main` (see [`references/release-checklist.md`](references/release-checklist.md)). Audit any finding first: rotate real credentials immediately; add verified synthetic test-fixture false positives to `.gitleaksignore` and re-scan to 0 leaks.

**Done when**: All six local gates pass with exit code `0` and Gitleaks reports `no leaks found`.

## Stage 4 — Land Release Prep on `main` & Verify Public CI / Security

1. Land the release-prep commit on `main` (via Squash PR or direct push under Admin bypass) and push `origin main`.
2. Watch `.github/workflows/ci.yml` (Quality Gates + Plop Scaffold, Build/Unit/Integration, Playwright E2E, Multi-Stage Docker + Trivy) and `.github/workflows/security.yml` (Audit, Gitleaks, CodeQL) on `main`.
   - If Dependabot PR runs saturate runners, cancel queued `dependabot/*` runs so `main` proceeds immediately.
   - Fix any CI-only test flake (e.g., DNS-dependent hostnames in `modelAllowedHosts` or tight polling hitting Redis 300/min rate limits), push to `main`, and re-watch until 100% green.

**Done when**: Both `ci.yml` and `security.yml` complete with `conclusion: success` on the exact `main` commit SHA to be tagged.

## Stage 5 — Tag Release & Post-Release Verification

1. Confirm `v*.*.*` tag protection ruleset is active on `tenson-dev/tenson`, then create and push the annotated tag on the green `main` commit:
   ```bash
   git tag -a vX.Y.Z "$(git rev-parse main)" -m "Tenson vX.Y.Z"
   git push origin vX.Y.Z
   ```
2. Watch `.github/workflows/release.yml` to completion (`Validate Tag, Version & Changelog`, multi-arch `tenson-api` + `tenson-admin` GHCR push, and `Create GitHub Release`).
3. Verify external deliverables end-to-end (commands in [`references/release-checklist.md`](references/release-checklist.md)):
   - GitHub Release exists, is non-draft, and carries extracted changelog notes.
   - Anonymous GHCR manifest check returns `HTTP 200` with `linux/amd64, linux/arm64` for `tenson-api:X.Y.Z`, `tenson-api:latest`, `tenson-admin:X.Y.Z`, and `tenson-admin:latest`. (If `401/403 DENIED`, ensure the org Packages setting allows Public packages and both container packages are set to Public in GitHub web settings.)
   - Cloudflare Pages production deployment for `main` succeeded and `https://tenson.dev/` (`HTTP 200`), `https://tenson.dev/docs/` (`HTTP 200`), and `https://tenson.dev/api/search` (`HTTP 200` + `content-type: application/json; charset=utf-8`) respond cleanly.

**Done when**: GitHub Release, anonymous dual-arch GHCR pulls, and live `tenson.dev` checks all pass.

## Stage 6 — Optional Showcase Visuals Refresh

Skip for patch releases with no UI changes. When UI or headline features change, or when requested by the user:

1. Follow [`references/showcase-visuals.md`](references/showcase-visuals.md) using an isolated `tenson_showcase` DB and Redis DB `/3` so the local dev DB stays untouched.
2. Visually inspect every generated PNG, extracted GIF key frames, and `social-preview.png` before committing `docs/assets/` and trilingual README updates.
3. Remind the user to upload `docs/assets/social-preview.png` in GitHub **Settings → Social preview** when the cover art changes.

> Keep `.agents/skills/`, `.claude/skills/`, and `skills-lock.json` intact throughout every release.
