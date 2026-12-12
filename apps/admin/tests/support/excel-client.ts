import { createApiClient } from "@workspace/api-client";

import { getBrowserApiHeaders } from "@/i18n/browser-regional-preferences";

export function createExcelTestClient(fetch: (request: Request) => Promise<Response>) {
  return createApiClient({
    baseUrl: "https://admin.local",
    getHeaders: getBrowserApiHeaders,
    fetch,
  }).fetchClient;
}
