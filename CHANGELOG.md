# Changelog

All notable changes to **Tenson** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-25

### Added

- Initial open-source baseline of **Tenson** monorepo (`apps/admin`, `apps/api`, `apps/web`, `packages/shared`, `packages/db`, `packages/api-client`, `packages/ui`, `tooling/plop`).
- Hierarchical PostgreSQL `ltree` **Department** tree, code-owned **Permission** catalog, and five-level **Data Scope** isolation.
- Native PostgreSQL Cookie **Session** authentication with Argon2id, **Impersonation**, **Audit Log**, **Login Log**, **System Settings**, **Dictionaries**, **Notices**, **Scheduled Jobs**, S3 private **Files** & **Attachment References**, Excel import/export, SSE realtime notifications, and tri-lingual (`zh-CN`, `en-US`, `ja-JP`) full-stack localization.
- **AI Agent platform** (`@tenson/agent`, `apps/api`, `apps/admin`) with the following capabilities:
  - Multi-agent management (**Agent Definitions** at `/agent/definitions`) with per-agent prompts, model overrides, tool/skill/MCP/knowledge bindings, role visibility, and bounded read-only subagent delegation.
  - Dedicated **Agent Workspace** (`/agent/chat`) and global Copilot drawer with durable SSE replay (`Last-Event-ID`), thread pinning/archiving/redacted Markdown export, multimodal chat attachments (documents, images, vision PDFs, audio/video transcription, voice dictation), and context compaction.
  - **Model Management** (`/agent/models`) supporting **Model Connections**, **Agent Models** (`llm`, `embedding`, `rerank`, `asr`), local Ollama pull/discovery, interactive Model Test & A/B comparison, and **Model Assignments** with ordered **Model Fallback Chains** and configurable runtime policies (`/agent/settings`).
  - **Knowledge Bases** (`/agent/knowledge`) backed by PostgreSQL `pgvector` + full-text hybrid retrieval, optional reranking, **Department** **Data Scope** & role isolation, document indexing workers, chunk previews, and retrieval testing.
  - **Agent Skills** (`/agent/skills`) supporting multi-source import (upload, GitHub, GitLab, registries, URL, inline), file browsing/export, on-demand resource reading, and sandboxed script execution.
  - **MCP Tool Sources** (`/agent/mcp`) for remote Streamable HTTP / SSE servers with SSRF allowlisting, encrypted credentials, per-user OAuth 2.1, administrator-approved tool/resource/prompt allowlists, and JSON import/redacted manifest export.
  - **Code Sandbox** (`@tenson/agent/code-mode`) with isolated code and script execution, optional self-hosted offline containers and managed output artifacts.
  - Personal **Agent Memory** persisted in PostgreSQL with semantic recall, automatic reconciliation, and self-service review/deletion in Account Center.
  - Personal **Agent Automations** (`/agent/automations` & Copilot `/schedule`), governed **Service Account** scheduled agent jobs, asynchronous human-in-the-loop approval inbox in **Notification Center** with expiry cleanup, and operational console (`/agent/runs`) linked to **Audit Logs**, Phoenix/Langfuse observability, quality overview, and offline **Evaluation Datasets**.
  - **AI Metering** (`@tenson/metering`, `/agent/metering`) with idempotent usage accounting, daily rollups, cost estimation, and four-scope (`global`, `dept`, `user`, `agent`) quota enforcement for `ai.requests`, `ai.tokens`, and `eval.judge`.
  - Declarative downstream Agent extension entrypoint (`apps/api/src/modules/agent/custom-tools.ts`) with duplicate/reserved tool name validation, plus **ADR-0028** documenting the business-agnostic foundation boundary and downstream customization guides.
- Open-source governance and community files (`LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, GitHub Issue/PR templates, `CODEOWNERS`, and Dependabot configuration).
- Automated security workflows (dependency audit, Gitleaks secret scanning, CodeQL SAST, and Trivy container image scanning).
- A tag-driven workflow validates the version and changelog, publishes multi-architecture `tenson-api` and `tenson-admin` images to GHCR, and creates the GitHub Release. The Worker and migrations share the API image. The optional `services/sandbox-gateway` is built separately from source using the `sandbox` Compose profile.
- Cloudflare Pages publishes the static docs at `https://tenson.dev` from `main` through native Git integration, independently of release tags. The Node.js 24 build includes static security headers and serves `/api/search` as JSON.
- Repository architecture guards verifying open-source baseline files, workspace package metadata consistency, ignore hygiene, README link integrity, and pinned GitHub Actions SHAs.

### Changed

- AI Agent and AI Metering are always mounted. Removed `AI_ENABLED` and `METERING_ENABLED`. Use `agent:*` Permissions for access and `agent.chatEnabled` to pause new chat requests.
- Renamed the project to **Tenson** and moved all workspace packages to `@tenson/*`. The documentation site defaults to `https://tenson.dev`.
- New installations use Tenson names for Compose projects, databases, storage buckets and browser preferences. The default blind index key derivation also changed. Existing installations using derived keys require a blind index rebuild before reuse. No stored data is migrated automatically.
- Unified all workspace `package.json` metadata (`version`, `license`, `description`, `repository`, `homepage`, `bugs`, `author`).
- Updated branch naming checks to tolerate external fork PR branches and provide bilingual Chinese/English guidance.
- Pinned GitHub Actions workflows to immutable commit SHAs with explicit least-privilege permissions.
- Aligned production Compose, Helm, environment examples and deployment guides on `0.1.0`. Production Compose pins `pgvector/pgvector:1.0.0-pg17`.
- The API logs a structured warning when a production `APP_URL` uses plain HTTP. Internal HTTP deployments can still start with the `__Host-` cookie prefix and `Secure` attribute disabled.

### Fixed

- Restored voice dictation on Admin pages by allowing same-origin microphone access in the Admin and Caddy `Permissions-Policy` headers. Camera and geolocation remain disabled.
- Resolved duplicate architecture decision numbers, completed both README indexes and synchronized the Chinese, English and Japanese deployment, SSE and monitoring guides.
- Fixed broken Chinese documentation links and anchor drift in `README.en.md`.
- Expanded `.gitignore` and `.dockerignore` coverage for local tooling and agent runtime state (`.remember/`, `.vercel/`, `.claude/settings.local.json`, `coverage/`, `*.log`).
