import { readFileSync } from "node:fs";
import path from "node:path";

import { createFromSource } from "fumadocs-core/search/server";
import { describe, expect, it } from "vitest";

import { prefix } from "@/i18n/config";

import { useDocsSource, WEB_ROOT } from "../support/docs";

describe("apps/web localized docs, Markdown, search and navigation", () => {
  const getSource = useDocsSource();

  it(
    "exports an advanced multilingual search index and scopes results to the requested locale",
    { timeout: 30_000 },
    async () => {
      const searchRouteSource = readFileSync(
        path.join(WEB_ROOT, "src/routes/api/search.ts"),
        "utf8",
      );
      expect(searchRouteSource).toContain('language: "multilingual"');

      const searchServer = createFromSource(getSource().source, {
        language: "multilingual",
      });

      const staticResponse = await searchServer.staticGET();
      expect(staticResponse.status).toBe(200);
      const exported = (await staticResponse.json()) as { type: string };
      expect(exported.type).toBe("advanced");

      for (const [locale, term] of [
        ["zh-CN", "数据范围"],
        ["en-US", "Authorization Snapshots"],
        ["ja-JP", "データ範囲"],
      ] as const) {
        const results = await searchServer.search(term, { locale });
        expect(
          results.some((item) => item.url.startsWith(prefix(locale) + "/docs/org-rbac-datascope")),
        ).toBe(true);
        expect(results.every((item) => item.url.startsWith(prefix(locale) + "/docs"))).toBe(true);
      }
      const queries = [
        { term: "数据范围", expectedUrlPrefix: "/docs/org-rbac-datascope" },
        { term: "权限快照", expectedUrlPrefix: "/docs/org-rbac-datascope" },
        { term: "模拟登录", expectedUrlPrefix: "/docs/auth-and-sessions" },
        { term: "ltree", expectedUrlPrefix: "/docs/org-rbac-datascope" },
        { term: "Cloudflare", expectedUrlPrefix: "/docs/deployment" },
        { term: "Scalar", expectedUrlPrefix: "/docs/api-and-conventions" },
        { term: "数据字典", expectedUrlPrefix: "/docs/dicts-and-configs" },
        { term: "系统参数", expectedUrlPrefix: "/docs/dicts-and-configs" },
        { term: "Tiptap", expectedUrlPrefix: "/docs/notices-and-richtext" },
        { term: "审计日志", expectedUrlPrefix: "/docs/audit-and-crypto" },
        { term: "Idempotency-Key", expectedUrlPrefix: "/docs/api-security" },
        { term: "DataTable", expectedUrlPrefix: "/docs/frontend-and-ui" },
        { term: "use-intl", expectedUrlPrefix: "/docs/i18n-and-timezone" },
        { term: "实体翻译", expectedUrlPrefix: "/docs/i18n-and-timezone" },
        { term: "RealtimeEventHub", expectedUrlPrefix: "/docs/realtime-sse" },
      ];

      for (const { term, expectedUrlPrefix } of queries) {
        const results = await searchServer.search(term);
        expect(results.length, `expected search results for "${term}"`).toBeGreaterThan(0);
        expect(
          results.some((item) => item.url.startsWith(expectedUrlPrefix)),
          `expected "${term}" to match ${expectedUrlPrefix}, got ${results.map((r) => r.url).join(", ")}`,
        ).toBe(true);
      }
    },
  );
});
