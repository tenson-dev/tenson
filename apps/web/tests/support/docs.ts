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

export function docUrls(locale: Locale) {
  const meta = JSON.parse(readFileSync(path.join(CONTENT_DOCS_DIR, "meta.json"), "utf8")) as {
    pages: string[];
  };
  const base = prefix(locale) + docsRoute;
  return meta.pages
    .filter((entry) => !entry.startsWith("---"))
    .map((slug) => (slug === "index" ? base : base + "/" + slug));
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
