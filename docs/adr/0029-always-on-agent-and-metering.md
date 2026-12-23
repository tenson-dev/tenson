# ADR-0029: Always-On AI Agent and AI Metering

- **Status:** Accepted
- **Date:** 2026-12-24
- **Supersedes (partially):** Opt-in `AI_ENABLED` and `METERING_ENABLED` environment gating in ADR-0023 and ADR-0024

## Context

ADR-0023 and ADR-0024 originally gated the **AI Agent** console, Account Center **Agent Memory** tab, `/api/agents/*`, and `/api/metering/*` behind `AI_ENABLED=false` (and `METERING_ENABLED=true`) environment toggles.

As **Tenson** matured into an Agent-first enterprise foundation (ADR-0028), keeping AI capabilities hidden behind process-level environment switches created three problems:

1. **Broken out-of-the-box onboarding**: Fresh deployments booted with the entire **AI Agent** module invisible until operators edited `.env` and restarted processes, even though zero-credential boot and optional model slots (ADR-0027) already prevented startup failures or unintended external API calls.
2. **Redundant control planes**: Visibility and access are already governed per **Role** via `agent:*` **Permissions**, **Data Scope**, and **Impersonation** guards, while emergency chat suspension and metering enforcement are already governed at runtime without restarts via **System Settings** (`agent.chatEnabled` and `agent.metering.enforcementMode`).
3. **Dual-mode maintenance burden**: Conditional OpenAPI route mounting, `GET /api/auth-config` feature advertising (`aiEnabled`), Admin `<AgentGate>` fallback views, and dual-matrix E2E suites doubled the state space without adding real security value.

## Decision

1. **Remove `AI_ENABLED` and `METERING_ENABLED`**:
   - The API always mounts `/api/agents/*`, `/api/agent/*`, and `/api/metering/*`, and always exposes them in the OpenAPI schema.
   - `GET /api/auth-config` returns public CAPTCHA configuration only (no `aiEnabled` flag).
   - Admin always includes the **AI Agent** navigation group and Account Center AI tabs, filtered solely by RBAC **Permissions** and **Impersonation** rules.
2. **Preserve zero-credential startup and runtime governance**:
   - Deployments boot cleanly without model credentials; chat becomes active once a chat **Model Assignment** is saved, while memory, evaluation, and transcription remain optional (ADR-0027).
   - Operators pause new chat generation at runtime via `agent.chatEnabled` and tune metering behavior via `agent.metering.enforcementMode` (`enforce` | `observe` | `off`), without restarting containers.
3. **Preserve Worker role separation**:
   - Only API processes run the `agent-evaluation` BullMQ consumer (`enableEvaluations: false` on standalone Workers) so external observability score publication remains centralized where Phoenix/Langfuse observers live.
   - Standalone Workers in production skip encrypted-credential consumers (webhooks, agent automations, dataset runs) when `FIELD_ENCRYPTION_KEY` is omitted instead of falling back to a development key.

## Consequences

- Single, deterministic OpenAPI contract, Admin navigation tree, and Playwright E2E regression suite.
- Historical ADRs (`ADR-0023`, `ADR-0024`) remain immutable records of their original decisions, with their environment-flag gating clauses superseded by this ADR.
