import { createApiClient } from "@tenson/api-client";

import { getBrowserApiHeaders } from "../../i18n/browser-regional-preferences";
import { sessionResponseMiddleware } from "../auth/session-sync";
import { ApiHttpError } from "./api-error";

export function createAdminApiClient(
  options?: Parameters<typeof createApiClient>[0],
  mode: "response" | "query" = "response",
) {
  const client = createApiClient({ getHeaders: getBrowserApiHeaders, ...options });
  if (mode === "query") {
    // The generated Query adapter otherwise throws the body alone, dropping HTTP status and headers.
    client.fetchClient.use({
      async onResponse({ response }) {
        if (!response.ok) throw await ApiHttpError.fromResponse(response);
      },
    });
  }
  client.fetchClient.use(sessionResponseMiddleware);
  return client;
}

export const apiFetchClient = createAdminApiClient().fetchClient;
export const $api = createAdminApiClient(undefined, "query").apiQuery;
