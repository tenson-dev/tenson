import createFetchClient, { type ClientOptions } from "openapi-fetch";
import createQueryClient from "openapi-react-query";

import type { components, paths } from "./generated/schema";

export type ApiPaths = paths;
export type ApiComponents = components;

export interface ApiClientOptions extends ClientOptions {
  getRequestHeaders?: () => HeadersInit;
}

export function createApiClient({ getRequestHeaders, ...options }: ApiClientOptions = {}) {
  const fetchClient = createFetchClient<paths>({
    baseUrl: "",
    credentials: "include",
    ...options,
  });

  if (getRequestHeaders) {
    fetchClient.use({
      onRequest({ request }) {
        new Headers(getRequestHeaders()).forEach((value, name) => {
          if (!request.headers.has(name)) request.headers.set(name, value);
        });
        return request;
      },
    });
  }

  const apiQuery = createQueryClient(fetchClient);

  return {
    fetchClient,
    apiQuery,
  };
}
