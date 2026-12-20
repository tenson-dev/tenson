# Optional Agent Model Assignments for chat-first startup

## Status

Accepted — supersedes the required-slot rules in ADR-0026.

## Context

ADR-0026 required administrators to configure four **Model Assignments** (`chat`, `memory`, `memoryEmbedding`, and `evaluation`) together before any **Agent Run** could start. New deployments and teams evaluating the platform with a single language model credential were blocked from starting a conversation until they also provisioned an embedding model and an evaluation judge model.

## Decision

Only the `chat` **Model Assignment** is required to start conversations. The remaining assignments are optional and degrade cleanly when absent:

- `memory` and `memoryEmbedding` form a paired optional capability. Administrators must configure both slots together or set `memory` to `null` to disable automatic **Agent Memory**. Partial configurations (only `memory` or only `memoryEmbedding`) are rejected with HTTP 400. When `memory` is `null`, saving removes both the `memory` and `memoryEmbedding` assignment rows in the same database transaction. When disabled, the agent runtime skips memory extraction, reconciliation, and recall middleware, while Account Center continues to let **Users** view and delete previously stored **Agent Memories** with a clear notice that automatic memory is off.
- `evaluation` is optional. Setting `evaluation` to `null` removes the `evaluation` assignment row (and its `samplePercent`). When absent, the runtime sets the LLM-as-a-Judge sampling rate to `0` and skips model judging, while rule evaluations (such as runtime guard checks and **Export Job** outcomes) and **User** feedback continue to enqueue and publish normally.
- `attachmentTranscription` remains optional and independent, using a supported speech recognition model when present.

Existing installations with all four slots configured continue to run with all capabilities enabled and require no manual migration.

The existing `agent_model_assignments` table schema and row-level check constraints remain unchanged because disabling an optional capability deletes its row(s) rather than storing partial rows. Disabling, deleting, or incompatibly editing an **Agent Model** referenced by any currently enabled optional assignment continues to return HTTP 409 until that assignment is cleared or reassigned.

To let conversation surfaces inspect runtime readiness without exposing Model Management data, the API exposes `GET /api/agents/{agentId}/capabilities` (protected by `agent:chat` with `blockImpersonation: true`). It returns whether chat is ready, the default chat model ID and reasoning effort (when configured), the list of enabled runtime-compatible `llm` **Agent Models** with display names, vision support, and valid chat reasoning efforts, plus `memoryEnabled` and `transcriptionEnabled` flags. It never exposes **Model Connection** credentials, account IDs, gateway IDs, connection IDs, providers, or upstream endpoint URLs.

## Consequences

- Teams can reach their first streaming conversation by adding a single enabled `llm` **Agent Model** and assigning the `chat` slot.
- Administrators can independently enable or disable **Agent Memory** and LLM-as-a-Judge evaluation in Model Management according to budget and compliance needs.
- **Users** retain privacy control over existing **Agent Memories** even when automatic memory is turned off.
- Downstream features (such as session-level model override and browser voice dictation) can build on `GET /api/agents/{agentId}/capabilities` as a single minimal capability contract.
