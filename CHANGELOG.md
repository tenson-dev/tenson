# Changelog

All notable changes to **Tenson** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Open-source governance and community files (`LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, GitHub Issue/PR templates, `CODEOWNERS`, and Dependabot configuration).
- Automated security workflows (dependency audit, Gitleaks secret scanning, CodeQL SAST, and Trivy container image scanning) and tag-driven release workflow (GitHub Release, multi-arch GHCR container images, and static docs build/deploy).
- Repository architecture guards verifying open-source baseline files, workspace package metadata consistency, ignore hygiene, README link integrity, and pinned GitHub Actions SHAs.

### Changed

- Renamed the project to **Tenson** and moved all workspace packages to `@tenson/*`. The documentation site defaults to `https://tenson.dev`.
- New installations use Tenson names for Compose projects, databases, storage buckets and browser preferences. The default blind index key derivation also changed. Existing installations using derived keys require a blind index rebuild before reuse. No stored data is migrated automatically.

- Unified all workspace `package.json` metadata (`version`, `license`, `description`, `repository`, `homepage`, `bugs`, `author`).
- Updated branch naming checks to tolerate external fork PR branches and provide bilingual Chinese/English guidance.
- Pinned GitHub Actions workflows to immutable commit SHAs with explicit least-privilege permissions.

### Fixed

- Fixed broken Chinese documentation links and anchor drift in `README.en.md`.
- Expanded `.gitignore` and `.dockerignore` coverage for local tooling and agent runtime state (`.remember/`, `.vercel/`, `.claude/settings.local.json`, `coverage/`, `*.log`).

## [0.1.0] - 2026-12-14

### Added

- Initial open-source baseline of **Tenson** monorepo (`apps/admin`, `apps/api`, `apps/web`, `packages/shared`, `packages/db`, `packages/api-client`, `packages/ui`, `tooling/plop`).
- Hierarchical PostgreSQL `ltree` **Department** tree, code-owned **Permission** catalog, and five-level **Data Scope** isolation.
- Native PostgreSQL Cookie **Session** authentication with Argon2id, **Impersonation**, **Audit Log**, **Login Log**, **System Settings**, **Dictionaries**, **Notices**, **Scheduled Jobs**, S3 private **Files** & **Attachment References**, Excel import/export, SSE realtime notifications, and tri-lingual (`zh-CN`, `en-US`, `ja-JP`) full-stack localization.
