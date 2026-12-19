# Assign Agent Models to chat, memory and evaluation

## Decision

This supersedes the runtime selection rules in ADR-0023 and ADR-0025. Administrators with `agent:model:update` save four **Model Assignments** together in Model Management. Chat, memory and evaluation each use an enabled chat **Agent Model** with an explicit protocol and optional reasoning effort. Memory also uses an enabled text embedding **Agent Model**. Multiple assignments can reference the same model.

The API resolves chat and memory from one database snapshot per **Agent Run**. An evaluation job resolves its model when it starts. Both use the assigned **Model Connection**, including its encrypted credential, destination checks and pinned network transport. The API can start with an empty catalog so administrators can configure it. Generation requires assignments. Reading and cancelling existing runs remain independent of model availability.

The API publishes reasoning effort levels for each registered chat model, keyed by its provider, exact upstream model ID and request protocol. The conversation assignment accounts for tool calls, which can require an explicit effort or a different protocol. Interactive tests use Messages for Anthropic and Chat Completions for other providers. Both the test panel and the assignment form use this catalog without contacting the provider. An unknown combination has no effort selector. A model default omits the parameter, while an explicit `none` is sent only when supported.

## Consequences

The deployment controls feature availability, network access, the Ollama origin and evaluation sampling. Model names, credentials, protocol and reasoning effort are managed in Admin. Changing a selection or rotating a credential affects subsequent requests. A referenced model must be reassigned before it can be disabled, deleted or switched to an incompatible type or provider. A model edit cannot invalidate a saved effort. If a provider capability changes between deployments, an affected assignment must be corrected before the next inference.

Memory records identify the embedding space by the service endpoint and upstream model name. When either changes, the next recall sends that owner's stored text to the selected embedding service and meters the new vectors. The update preserves the facts and their identities. A concurrent edit or deletion invalidates the write. Viewing or deleting a memory in Account Center never sends the text to a model.
