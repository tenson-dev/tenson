# Share model credentials within Model Management

## Context

Administrators can register several models with one provider account. Storing credentials per model makes rotation inconsistent. A separate provider menu would also require an extra setup step for a single model.

## Decision

Extend ADR-0024 with one **Model Management** page at `/agent/models`. An **Agent Model** refers to one **Model Connection**. Administrators create the connection inline or choose an existing one. A connection owns the provider, endpoint, provider-specific identifiers and optional encrypted credential. It has no independent lifecycle outside the catalog.

Bind encrypted credentials to the connection ID under ADR-0020. A change of destination cannot implicitly reuse the saved credential. The API exposes only whether a credential exists. Testing requires a separate **Permission** because it sends a sample request that the provider can bill. The server controls access to internal targets through `AI_MODEL_ALLOWED_HOSTS`.

Administrators with the create **Permission** can request a directory for the selected model type. Discovery reads the upstream directory without running inference or creating a connection. Public catalogs receive no credential. An entry in any directory can still require a separate model test. The UI distinguishes the public, account and server directories.

Saving a selection inserts all the **Agent Models** on one **Model Connection** in a single transaction. During batch creation, lock the existing connection before checking for a conflicting model ID of the same type. This prevents concurrent selections from silently duplicating entries or leaving a partial batch.

## PDF input and remote retention

Only a direct OpenAI connection with the fixed vendor endpoint, a stored credential and an exact Responses model supporting both PDF input and Files references may upload a PDF. The API uses the same managed transport as inference. It sends a normalized filename and explicitly requests expiration 86,400 seconds after creation through the [OpenAI Files API](https://developers.openai.com/api/reference/resources/files/methods/create/). [PDF input](https://developers.openai.com/api/docs/guides/file-inputs/) consumes page images and extracted text. The request budget counts original bytes across native PDFs, including remote references.

When native input is unavailable for a PDF, the Worker’s text-layer inspection determines which pages need image input. A language model (`llm`) with vision input enabled (`supportsVision`) receives the extracted text and a WebP image for each page without text. Each image is labeled with the original File ID and page number. Text-only models receive the readable pages and cannot accept a scan-only PDF. The text query tool still reports missing text layers. No OCR transcript is stored.

Reserve context and inline bytes for the entire turn before rendering. Render selected pages sequentially at a maximum long edge of 1,536 pixels. Each page reserves up to nine 512-pixel tiles and, for inline delivery, the Base64 size of 2 MiB. URL delivery uses the private image derivative lifecycle, with a one-based page number in the derivative key. Whole-image derivatives use zero. Recheck access before delivery and retire all pages with the last conversation reference.

An access version identifies one destination and credential on a Model Connection. Replacing a credential or changing an endpoint, account or gateway increments it. Renaming the connection and re-encrypting the same stored credential preserve the version. After checking current access to the original, the API can claim one upload for a File, connection and access version. Record the provider receipt before rechecking the Agent Run, reference and connection to publish it. The network request runs outside the transaction. A missing file or confirmed expiry permits a fresh upload. An authorization error stops delivery.

When the last conversation reference goes away, the access version changes or the last Agent Model is removed or moved, revoke reuse in that transaction. Only Agent Models keep a connection alive. Each upload has a separate cleanup record with the original connection ID and version, independent of both active tables. It stores no credentials or destination URL. A late receipt can complete cleanup even after the original or connection has been deleted.

The Worker continues cleanup with AI disabled. It retries deletion only through the same authorized connection version. If that version is gone, it waits for the provider-confirmed expiry. The audit distinguishes deletion, confirmed absence and expiry without recording remote IDs. A receipt without a confirmed expiry cannot be published. Request immediate deletion where possible. If neither deletion nor expiration is confirmed, retain the exception and alert operators. Local cleanup proceeds independently.

## Built-in Ollama

The Ollama action next to Add Model opens a service panel. Ollama is a source, independent of the model type. The panel and model picker use the same deployment origin (`OLLAMA_BASE_URL`). Only this fixed origin is trusted for native Ollama requests and its credential-free OpenAI-compatible endpoint. This does not grant access to private targets for user-defined connections. A change of origin changes the server used by the built-in source without forwarding stored credentials.

Listing installed models requires `agent:model:list`. Pulling model files requires `agent:model:pull` because it consumes disk and bandwidth. Downloading does not create an Agent Model. Adding one still requires the create Permission.

## Consequences

Editing a connection affects all its models. Removing the last reference deletes the connection in the same transaction. Tests can run before saving. They verify only the requested capability. Registration alone leaves model selection unchanged. ADR-0026 supersedes the original decision to select conversation, memory and evaluation models through deployment settings.
