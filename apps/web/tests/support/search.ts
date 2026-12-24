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
        results.some((item) => item.url.startsWith(prefix(locale) + "/docs/org-rbac-datascope")),
      ).toBe(true);
      expect(results.every((item) => item.url.startsWith(prefix(locale) + "/docs"))).toBe(true);
    }
    const client = staticClient({ from, locale: i18n.defaultLanguage });
    const queries = [
      { term: "数据范围", expectedUrlPrefix: "/docs/org-rbac-datascope" },
      { term: "权限快照", expectedUrlPrefix: "/docs/org-rbac-datascope" },
      { term: "模拟登录", expectedUrlPrefix: "/docs/auth-and-sessions" },
      { term: "ltree", expectedUrlPrefix: "/docs/org-rbac-datascope" },
      { term: "智能体定义", expectedUrlPrefix: "/docs/agent-definitions" },
      { term: "知识库", expectedUrlPrefix: "/docs/agent-knowledge" },
      { term: "我的自动化", expectedUrlPrefix: "/docs/agent-automations" },
      { term: "个人记忆", expectedUrlPrefix: "/docs/agent-chat" },
      { term: "MCP", expectedUrlPrefix: "/docs/agent-mcp" },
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
