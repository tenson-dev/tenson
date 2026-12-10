import { createApiClient } from "@workspace/api-client";

import { getBrowserApiHeaders } from "../i18n/preferences";

const client = createApiClient({ getHeaders: getBrowserApiHeaders });

export const apiFetchClient = client.fetchClient;
export const $api = client.apiQuery;
