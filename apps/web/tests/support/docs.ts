import { readFileSync } from "node:fs";
import path from "node:path";

import { fumadocsMdx } from "fumadocs-mdx/vite";
import { createServer, createServerModuleRunner, type ViteDevServer } from "vite";
import { afterAll, beforeAll } from "vitest";

import { type Locale, prefix } from "@/i18n/config";
import { docsRoute } from "@/lib/shared";
import type * as sourceModule from "@/lib/source";

export const WEB_ROOT = path.resolve(import.meta.dirname, "../..");
const CONTENT_DOCS_DIR = path.join(WEB_ROOT, "content/docs");

export function expectedGroups(locale: Locale) {
  const filename = locale === "zh-CN" ? "meta.json" : `meta.${locale}.json`;
  function readMeta(folder: string) {
    return JSON.parse(readFileSync(path.join(CONTENT_DOCS_DIR, folder, filename), "utf8")) as {
      title: string;
      pages: string[];
    };
  }
  const base = prefix(locale) + docsRoute;
  const [separator, ...entries] = readMeta("").pages;
  const root = { name: separator!.slice(3, -3), urls: [] as string[] };
  const groups = [root];
  for (const entry of entries) {
    if (["index", "getting-started", "architecture"].includes(entry)) {
      root.urls.push(entry === "index" ? base : base + "/" + entry);
    } else {
      const { title, pages } = readMeta(entry);
      const url = base + "/" + entry;
      groups.push({
        name: title,
        urls: pages.map((page) => (page === "index" ? url : url + "/" + page)),
      });
    }
  }
  return groups;
}

export function docUrls(locale: Locale) {
  return expectedGroups(locale).flatMap((group) => group.urls);
}

export function useDocsSource() {
  return useDocsModule<typeof sourceModule>("src/lib/source.ts");
}

export function useDocsModule<T>(entry: string) {
  let viteServer: ViteDevServer | undefined;
  let moduleRunner: ReturnType<typeof createServerModuleRunner> | undefined;
  let loadedModule: T;

  beforeAll(async () => {
    viteServer = await createServer({
      root: WEB_ROOT,
      configFile: false,
      // 文档测试与开发服务器的插件不同，不能共用 Vite 的依赖缓存。
      cacheDir: "node_modules/.vite/web-site-test",
      logLevel: "silent",
      plugins: [fumadocsMdx()],
      resolve: { tsconfigPaths: true },
      server: { middlewareMode: true },
      appType: "custom",
    });
    moduleRunner = createServerModuleRunner(viteServer.environments.ssr);
    loadedModule = await moduleRunner.import<T>(path.join(WEB_ROOT, entry));
  });

  afterAll(async () => {
    try {
      await moduleRunner?.close();
    } finally {
      await viteServer?.close();
    }
  });

  return () => loadedModule;
}
