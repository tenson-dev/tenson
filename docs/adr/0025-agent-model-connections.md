# Share model credentials within Model Management

## Context

Administrators can register several models with one provider account. Storing credentials per model makes rotation inconsistent. A separate provider menu would also require an extra setup step for a single model.

## Decision

Extend ADR-0024 with one **Model Management** page at `/agent/models`. An **Agent Model** refers to one **Model Connection**. Administrators create the connection inline or choose an existing one. A connection owns the provider, endpoint, provider-specific identifiers and optional encrypted credential. It has no independent lifecycle outside the catalog.

Bind encrypted credentials to the connection ID under ADR-0020. A change of destination cannot implicitly reuse the saved credential. The API exposes only whether a credential exists. Testing requires a separate **Permission** because it sends a sample request that the provider can bill. The server controls access to internal targets through `AI_MODEL_ALLOWED_HOSTS`.

Administrators with the create **Permission** can request a directory for the selected model type. Discovery reads the upstream directory without running inference or creating a connection. Public catalogs receive no credential. An entry in any directory can still require a separate model test. The UI distinguishes the public, account and server directories.

Saving a selection inserts all the **Agent Models** on one **Model Connection** in a single transaction. During batch creation, lock the existing connection before checking for a conflicting model ID of the same type. This prevents concurrent selections from silently duplicating entries or leaving a partial batch.

## Built-in Ollama

The Ollama action next to Add Model opens a service panel. Ollama is a source, independent of the model type. The panel and model picker use the same deployment origin (`OLLAMA_BASE_URL`). Only this fixed origin is trusted for native Ollama requests and its credential-free OpenAI-compatible endpoint. This does not grant access to private targets for user-defined connections. A change of origin changes the server used by the built-in source without forwarding stored credentials.

Listing installed models requires `agent:model:list`. Pulling model files requires `agent:model:pull` because it consumes disk and bandwidth. Downloading does not create an Agent Model. Adding one still requires the create Permission.

## Consequences

Editing a connection affects all its models. Removing the last reference deletes the connection in the same transaction. Tests can run before saving. They verify only the requested capability. Registration alone leaves model selection unchanged. ADR-0026 supersedes the original decision to select conversation, memory and evaluation models through deployment settings.
