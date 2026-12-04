import { createApiClient } from "@workspace/api-client";

const client = createApiClient();

export const apiFetchClient = client.fetchClient;
export const $api = client.apiQuery;
