import { describe, expect, it } from "vitest";

import type * as searchRoute from "@/routes/api/search";

import { useDocsModule } from "../support/docs";
import { expectSearchIndex } from "../support/search";

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSearchRoute = useDocsModule<typeof searchRoute>("src/routes/api/search.ts");

  it(
    "exports an advanced multilingual search index and scopes results to the requested locale",
    { timeout: 30_000 },
    async () => {
      const { Route } = getSearchRoute();
      const handlers = Route.options.server?.handlers as { GET(): Promise<Response> };
      const staticResponse = await handlers.GET();
      expect(staticResponse.status).toBe(200);
      await expectSearchIndex(await staticResponse.text());
    },
  );
});
