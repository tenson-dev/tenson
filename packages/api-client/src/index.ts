import createFetchClient, { type ClientOptions } from "openapi-fetch";
import createQueryClient from "openapi-react-query";

import type { components, paths } from "./generated/schema";

export type ApiPaths = paths;
export type ApiComponents = components;

export function createApiClient(options?: ClientOptions) {
  const fetchClient = createFetchClient<paths>({
    baseUrl: "",
    credentials: "include",
    ...options,
  });

  const queryClient = createQueryClient(fetchClient);

  return {
    fetchClient,
    queryClient,
  };
}
