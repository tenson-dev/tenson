import { staticClient } from "fumadocs-core/search/client/orama-static";
import { expect } from "vitest";

import { i18n, prefix } from "@/i18n/config";

export async function expectSearchIndex(contents: string) {
  const exported = JSON.parse(contents) as { type: string; language: string; i18n: boolean };
  expect(exported.type).toBe("advanced");
  expect(exported.language).toBe("multilingual");
  expect(exported.i18n).toBe(true);

  // 让官网使用的静态客户端从原始响应或构建文件读取索引。
  const from = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  try {
    for (const [locale, term] of [
      ["zh-CN", "数据范围"],
      ["en-US", "Authorization Snapshots"],
      ["ja-JP", "データ範囲"],
    ] as const) {
      const results = await staticClient({ from, locale }).search(term);
      expect(
        results.some((item) =>
          item.url.startsWith(prefix(locale) + "/docs/platform/rbac-and-data-scope"),
        ),
      ).toBe(true);
      expect(results.every((item) => item.url.startsWith(prefix(locale) + "/docs"))).toBe(true);
    }
    const client = staticClient({ from, locale: i18n.defaultLanguage });
    const queries = [
      { term: "数据范围", expectedUrlPrefix: "/docs/platform/rbac-and-data-scope" },
      { term: "权限快照", expectedUrlPrefix: "/docs/platform/rbac-and-data-scope" },
      { term: "模拟登录", expectedUrlPrefix: "/docs/platform/auth-and-sessions" },
      { term: "ltree", expectedUrlPrefix: "/docs/platform/rbac-and-data-scope" },
      { term: "智能体定义", expectedUrlPrefix: "/docs/ai-agent/orchestration" },
      { term: "知识库", expectedUrlPrefix: "/docs/ai-agent/orchestration" },
      { term: "我的自动化", expectedUrlPrefix: "/docs/ai-agent/automations-and-runs" },
      { term: "个人记忆", expectedUrlPrefix: "/docs/ai-agent/chat-and-memory" },
      { term: "MCP", expectedUrlPrefix: "/docs/ai-agent/orchestration" },
      { term: "Cloudflare", expectedUrlPrefix: "/docs/deployment/static-docs" },
      { term: "PgBouncer", expectedUrlPrefix: "/docs/deployment/kubernetes" },
      { term: "VALIDATION_ERROR", expectedUrlPrefix: "/docs/reference/glossary-and-errors" },
      { term: "Scalar", expectedUrlPrefix: "/docs/guides/api-and-sdk" },
      { term: "数据字典", expectedUrlPrefix: "/docs/platform/dicts-and-settings" },
      { term: "系统参数", expectedUrlPrefix: "/docs/platform/dicts-and-settings" },
      { term: "Tiptap", expectedUrlPrefix: "/docs/platform/notices-and-realtime" },
      { term: "审计日志", expectedUrlPrefix: "/docs/platform/security-and-audit" },
      { term: "Idempotency-Key", expectedUrlPrefix: "/docs/platform/security-and-audit" },
      { term: "DataTable", expectedUrlPrefix: "/docs/guides/frontend-and-ui" },
      { term: "use-intl", expectedUrlPrefix: "/docs/guides/i18n-and-timezone" },
      { term: "实体翻译", expectedUrlPrefix: "/docs/guides/i18n-and-timezone" },
      { term: "SSE", expectedUrlPrefix: "/docs/platform/notices-and-realtime" },
    ];

    for (const { term, expectedUrlPrefix } of queries) {
      const results = await client.search(term);
      expect(results.length, `expected search results for "${term}"`).toBeGreaterThan(0);
      expect(
        results.some((item) => item.url.startsWith(expectedUrlPrefix)),
        `expected "${term}" to match ${expectedUrlPrefix}, got ${results.map((r) => r.url).join(", ")}`,
      ).toBe(true);
    }
  } finally {
    URL.revokeObjectURL(from);
  }
}
