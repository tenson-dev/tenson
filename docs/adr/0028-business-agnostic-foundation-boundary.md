# ADR-0028: Business-Agnostic General-Purpose Foundation Boundary

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

As **Tenson** expands beyond core RBAC administration into AI Agents, **Knowledge Bases**, **MCP Tool Sources**, **Agent Automations**, **AI Metering**, and isolated code execution, recurring feature requests naturally pull the repository toward vertical business modules (such as OA, CRM, finance, or ticketing), tightly coupled third-party IM channels, heavyweight visual workflow builders, or vendor-specific document/guardrail pipelines.

Without an explicit scope boundary, the platform risks accumulating business-specific assumptions and maintenance debt that make it harder for downstream teams to adopt as a clean foundation or merge upstream updates.

## Decision

**Tenson** is positioned strictly as a **business-agnostic, general-purpose enterprise administration and AI Agent development foundation**, never as a vertical business application or an all-in-one SaaS workflow suite.

### 1. What Belongs in Core

- Cross-cutting enterprise infrastructure and governance: identity, **Sessions**, **Departments**, **Roles**, **Permissions**, **Data Scope**, **Audit Logs**, **System Settings**, **Dictionaries**, **Notices**, **Scheduled Jobs**, **Files**, **Excel Import/Export**, **Outbound Webhooks**, and observability.
- Business-agnostic AI Agent runtime, console, and governance: **Agent Definitions**, **Model Connections** / **Model Assignments**, **Agent Skills**, **MCP Tool Sources**, **Knowledge Bases**, **Agent Memory**, **Agent Automations**, **Agent Runs**, human-in-the-loop approvals, **AI Metering**, evaluations, and isolated sandbox protocols.
- Declarative extension points and scaffolding (`defineAgentTool`, **Import/Export Definitions**, **Attachment Fields**, **System Settings**, `pnpm gen:module`, and optional adapter interfaces) so downstream teams attach their own domain logic with minimal upstream merge conflict.

### 2. What Stays Outside Core

- **Vertical business domains**: No industry- or company-specific business modules (e.g., ERP, CRM, HR, procurement, finance, or bespoke approval workflows) in core packages or routes. Demonstration code remains isolated behind explicit demo flags (`ENABLE_DEMO_MODULES`).
- **Hard-wired third-party channels and vendor stacks**: Avoid embedding specific IM bot platforms (Feishu, DingTalk, WeCom, Slack), proprietary OCR/document-parsing engines, or opinionated content-moderation SaaS directly inside core API/runtime modules. Support these through external **MCP Tool Sources**, **Outbound Webhooks**, or decoupled optional adapters.
- **Heavyweight visual workflow/DAG engines**: Keep orchestration grounded in composable primitives (**Agent Skills**, **Agent Automations**, bounded delegation, and BullMQ **Scheduled Jobs**) rather than turning the foundation into a general visual workflow platform.
- **Single-scenario special cases in generic layers**: Never hardcode business names, tool/skill allowlists/blocklists, or vertical heuristics into shared packages (`packages/agent`, `packages/db`, `packages/shared`, `packages/ui`) or generic prompts.

### 3. Upstream Core vs. Downstream Development

- This boundary governs the **upstream Tenson repository** and the **generic core layers** (`packages/*` and built-in system/agent infrastructure).
- Downstream teams adopting **Tenson** as a template or fork are expected to build vertical business domains, custom Agent tools/skills, and third-party channel integrations—by placing them in isolated business module directories (for example via `pnpm gen:module`) and declarative extension entrypoints while keeping the generic core layers business-agnostic for low-conflict upstream sync.

## Consequences

- New feature proposals and PRs must pass the foundation test: _is this a reusable cross-cutting primitive or extension seam, or a specific business workflow?_
- When a real enterprise requirement varies widely across organizations (such as OCR engines, IM channels, or custom guardrails), core provides clean interfaces, hooks, or protocol boundaries while leaving concrete business implementations to downstream repositories or optional packages.
- Downstream teams can build domain modules on top of **Tenson** while keeping upstream upgrades predictable and low-conflict.
