# Assign Agent Models to chat, memory, evaluation and attachment transcription

## Decision

This supersedes the runtime selection rules in ADR-0023 and ADR-0025. Administrators with `agent:model:update` save four required **Model Assignments** and one optional assignment together in Model Management. The required `chat`, `memory` and `evaluation` slots each use an enabled language (`llm`) **Agent Model** with an explicit protocol and optional reasoning effort. The fourth slot, `memoryEmbedding`, uses an enabled text embedding **Agent Model**. Multiple assignments can reference the same model.

The `attachmentTranscription` slot is optional. Administrators can select an enabled speech recognition model with a supported transcription transport, reassign it or clear the selection. Discovery, registration and model tests leave the assignment unchanged. The catalog returns `scenes: null` until the first group is saved. Once configured, the group always includes `attachmentTranscriptionModelId`, even when its value is null. The API requires this field on every save. A null value removes the assignment row. Both transcription and embedding rows have a null protocol and reasoning effort. Existing installations keep their four assignments without selecting a speech service.

The evaluation assignment stores `samplePercent`, a required integer from 0 through 100. New forms and migrated evaluation assignments start at 10%. Only eligible replies are sampled. Zero disables model judging for new runs while rule checks and queued jobs continue.

The API resolves chat, memory, the sampling percentage and the optional attachment transcription assignment from one database snapshot per **Agent Run**. An evaluation job resolves its model when it starts. Both use the assigned **Model Connection**, including its encrypted credential, destination checks and pinned network transport. The API can start with an empty catalog so administrators can configure it. Conversation requires the chat, memory and memory embedding assignments. Only audio and video attachments require the transcription assignment. Reading, cancelling and deleting existing runs remain independent of model availability.

The API publishes reasoning effort levels for each registered chat model, keyed by its provider, exact upstream model ID and request protocol. The conversation assignment accounts for tool calls, which can require an explicit effort or a different protocol. Interactive tests use Messages for Anthropic and Chat Completions for other providers. Both the test panel and the assignment form use this catalog without contacting the provider. An unknown combination has no effort selector. A model default omits the parameter, while an explicit `none` is sent only when supported.

## Consequences

The deployment controls feature availability, network access and the Ollama origin. Evaluation sampling, model names, credentials, protocol and reasoning effort are managed in Admin. Changing a selection or rotating a credential affects subsequent requests. Before disabling, deleting or switching a referenced model to an incompatible type or provider, an administrator must reassign it or clear the optional assignment. A model edit cannot invalidate a saved effort. If a provider capability changes between deployments, an affected assignment must be corrected before the next inference.

Memory records identify the embedding space by the service endpoint and upstream model name. When either changes, the next recall sends that owner's stored text to the selected embedding service and meters the new vectors. The update preserves the facts and their identities. A concurrent edit or deletion invalidates the write. Viewing or deleting a memory in Account Center never sends the text to a model.
