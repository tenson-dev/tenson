import { createOpenAPIPage } from "fumadocs-openapi/ui";

import { withBasePath } from "@/lib/base-path";

import "@/styles/api-reference.css";

let cachedDocumentPromise: Promise<Record<string, unknown>> | null = null;

async function loadDocument(id: string) {
  if (import.meta.env.SSR) {
    const { openapi } = await import("@/lib/openapi");
    return (await openapi.getSchema(id)).bundled;
  }
  if (!cachedDocumentPromise) {
    cachedDocumentPromise = fetch(withBasePath("/openapi.json")).then(async (res) => {
      if (!res.ok) {
        cachedDocumentPromise = null;
        throw new Error(`Failed to load OpenAPI document (${res.status})`);
      }
      return (await res.json()) as Record<string, unknown>;
    });
  }
  return (await cachedDocumentPromise) as never;
}

export const OpenAPIPage = createOpenAPIPage({
  loadDocument,
  playground: {
    enabled: false,
  },
  showResponseSchema: true,
});
