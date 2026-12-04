import { createApiClient } from "@workspace/api-client";

const client = createApiClient({
  baseUrl: "",
  credentials: "include",
});

export const apiFetchClient = client.fetchClient;
export const $api = client.queryClient;
