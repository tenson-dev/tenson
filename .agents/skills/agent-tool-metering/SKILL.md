---
name: agent-tool-metering
description: Add or change a module, Excel import/export, defineAgentTool, or usage quota in this Tenson workspace. Use for Agent permissions, Data Scope, approval, and metering integration. Development only, not a runtime Skill.
---

# Extend a module without bypassing its policies

Read `AGENTS.md`, `apps/api/AGENTS.md` and `docs/agents/architecture-boundaries.md`. Use the installed 1.x contracts. From the repository root, run `pnpm exec intent list`, then load the relevant guides:

```sh
pnpm exec intent load @tanstack/ai#ai-core/tool-calling
pnpm exec intent load @tanstack/ai-persistence#ai-persistence
pnpm exec intent load @tanstack/ai-skills#ai-skills
pnpm exec intent load @tanstack/ai-memory#tanstack-ai-memory
```

## Start with the business operation

- For a new module, run `pnpm gen:module` and follow `apps/web/content/docs/scaffolding.mdx`. Register Permissions in the catalog, apply the effective Authorization Snapshot and Data Scope in the existing service/query path, and test another Department's access before exposing a tool. Use `pnpm openapi:check` after contract changes; Admin consumes the generated client.
- For Excel, follow `apps/api/src/modules/users/` and `apps/web/content/docs/storage-and-excel-io.mdx`. Reuse the registered endpoint and service. On import, reauthorize in the commit transaction with `plan.authorize(tx)` and verify locked matches. On export, pass the authenticated actor to `executeExport`; let the service reserve, settle or release `export.rows`. Return the Export Job card via `resultMetadata`, not rows or signed URLs in model text. Do not charge the tool a second time.

## Register the tool

1. In the API module, import `defineAgentTool` from `@tenson/agent/server`. Supply a unique name, description, strict input schema, output schema, `permission`, `riskLevel` and any `additionalPermissions`. Use `.server(async (input, { context }) => …)` with `AgentAuthContext`, never Hono Context or client-supplied scope. See `apps/api/src/modules/agent/department-audit.ts`.
2. Export a `CustomAgentToolProvider` from your business module (for example `apps/api/src/modules/<module>/agent-tools.ts`) and register it in `customToolProviders` in `apps/api/src/modules/agent/custom-tools.ts` (avoid editing `builtins.ts` or `chat.ts` directly). Registered tools automatically participate in Agent Definition tool choices, permission governance (`builtinPolicies`), chat, delegation, automation, and approval-resume runtimes. Client tools also register their browser handler in `apps/admin/src/lib/agent-client.ts`. Only cache safe reads. For `write` or `destructive`, follow `user-status.ts`: bind the approval to the target and arguments, recheck authorization at execution, and record the committed diff for the Audit Log. A form answer is not approval. Test denial, Impersonation and duplicate resumes.
3. Place runtime SOPs under `packages/agent/skills/` with their required Permissions. Never execute scripts from a Skill. Keep development guides here and server imports out of Admin; use only the Agent client and UI entry points there.

## Meter once at the owning boundary

Use `createAgentMeter(runtime)` for model work. `admit` checks request and budget policies before generation; `record` settles measured tokens. For non-model work, follow `apps/api/src/modules/metering/policies.ts` and `exports/service.ts`: select all applicable scopes, enforce before work, use integer quantities and a stable idempotency key for retries, and record actual usage via the injected metering service. Preserve 429 (retry), 402 (budget) and 503 (unavailable); disabled metering must not disable authorization. Do not create a second Redis client or queue in a tool.

Use `fakeText()` from `@tenson/agent/testing` only in tests. Verify success, quota denial before side effects, and an out-of-scope User. Run `pnpm check`, the affected workspace tests and `pnpm build && pnpm test:build`.
