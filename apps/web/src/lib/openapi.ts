import { resolve } from "node:path";

import type * as PageTree from "fumadocs-core/page-tree";
import { loader } from "fumadocs-core/source";
import { createOpenAPI } from "fumadocs-openapi/server";

import { type Locale, prefix } from "@/i18n/config";
import { messages } from "@/i18n/messages";

const OPENAPI_FILE = resolve(process.cwd(), "public/openapi.json");

export const openapi = createOpenAPI({
  input: {
    tenson: OPENAPI_FILE,
  },
  includeDocument: false,
});

const rawSource = await openapi.staticSource({
  per: "tag",
});

export const apiSource = loader({
  source: rawSource,
  baseUrl: "/api-reference",
  plugins: [openapi.loaderPlugin()],
});

interface ApiGroupSpec {
  id: string;
  label: Record<Locale, string>;
  slugs: readonly string[];
}

const API_GROUPS: readonly ApiGroupSpec[] = [
  {
    id: "auth",
    label: { "zh-CN": "认证与权限", "en-US": "Auth & Access", "ja-JP": "認証と権限" },
    slugs: ["auth", "sso", "api-keys", "sessions", "authz"],
  },
  {
    id: "org",
    label: { "zh-CN": "组织与用户", "en-US": "Users & Organization", "ja-JP": "組織とユーザー" },
    slugs: ["users", "departments", "roles"],
  },
  {
    id: "platform",
    label: { "zh-CN": "平台与文件", "en-US": "Platform & Files", "ja-JP": "プラットフォーム" },
    slugs: [
      "dashboard",
      "notices",
      "events",
      "files",
      "exports",
      "configs",
      "system-settings",
      "dictionaries",
    ],
  },
  {
    id: "ops",
    label: { "zh-CN": "运维与可观测", "en-US": "Operations", "ja-JP": "運用・監視" },
    slugs: ["webhooks", "logs", "monitor"],
  },
  {
    id: "agents",
    label: {
      "zh-CN": "AI 智能体与计量",
      "en-US": "AI Agents & Metering",
      "ja-JP": "AI エージェント",
    },
    slugs: ["agents", "agent-automations", "metering"],
  },
  {
    id: "system",
    label: { "zh-CN": "系统与示例", "en-US": "System & Examples", "ja-JP": "システム・サンプル" },
    slugs: ["attachment-examples", "system"],
  },
];

export interface ApiModuleSummary {
  slug: string;
  url: string;
  title: string;
  description: string;
  operationCount: number;
  group: string;
}

export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s*\n+\s*-\s*/g, " ")
    .replace(/\s*\n+\s*/g, " ")
    .trim();
}

export function getApiReferenceSlugs(): string[] {
  return apiSource.getPages().map((page) => page.slugs[0] ?? "");
}

export function getApiModules(locale: Locale): ApiModuleSummary[] {
  const base = prefix(locale);
  const pageBySlug = new Map(apiSource.getPages().map((page) => [page.slugs[0] ?? "", page]));
  const result: ApiModuleSummary[] = [];
  const seen = new Set<string>();

  for (const group of API_GROUPS) {
    for (const slug of group.slugs) {
      const page = pageBySlug.get(slug);
      if (!page) continue;
      seen.add(slug);
      const props = page.data.getOpenAPIPageProps();
      result.push({
        slug,
        url: `${base}/api-reference/${slug}`,
        title: page.data.title,
        description: stripInlineMarkdown((page.data.description ?? "").split("\n")[0] ?? ""),
        operationCount: props.operations?.length ?? 0,
        group: group.label[locale],
      });
    }
  }

  for (const [slug, page] of pageBySlug) {
    if (seen.has(slug)) continue;
    const props = page.data.getOpenAPIPageProps();
    result.push({
      slug,
      url: `${base}/api-reference/${slug}`,
      title: page.data.title,
      description: (page.data.description ?? "").split("\n")[0] ?? "",
      operationCount: props.operations?.length ?? 0,
      group: messages[locale].api,
    });
  }

  return result;
}

export function getApiPageTree(locale: Locale): PageTree.Root {
  const base = prefix(locale);
  const modules = getApiModules(locale);
  const byGroup = new Map<string, ApiModuleSummary[]>();
  for (const mod of modules) {
    const list = byGroup.get(mod.group) ?? [];
    list.push(mod);
    byGroup.set(mod.group, list);
  }

  const children: PageTree.Node[] = [
    {
      type: "page",
      name: messages[locale].api,
      url: `${base}/api-reference`,
    },
  ];

  for (const [groupName, items] of byGroup) {
    children.push({ type: "separator", name: groupName });
    for (const item of items) {
      children.push({
        type: "page",
        name: item.title,
        url: item.url,
      });
    }
  }

  return {
    name: messages[locale].api,
    children,
  };
}

export function getApiNavigation(slug: string | undefined, locale: Locale) {
  const base = prefix(locale);
  const modules = getApiModules(locale);
  const overview = {
    url: `${base}/api-reference`,
    title: messages[locale].api,
    description: messages[locale].apiRefDescription,
  };
  const sequence = [overview, ...modules];
  const index = slug
    ? sequence.findIndex((item) => item.url === `${base}/api-reference/${slug}`)
    : 0;
  const current = slug ? modules.find((item) => item.slug === slug) : undefined;

  return {
    group: current?.group ?? messages[locale].api,
    previous: index > 0 ? sequence[index - 1] : undefined,
    next: index >= 0 && index + 1 < sequence.length ? sequence[index + 1] : undefined,
  };
}
