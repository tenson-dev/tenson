import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defineConfig, type Plugin, runnerImport } from "vite";

import { i18n, normalizeBasePath, prefix } from "./src/i18n/config.ts";
import type * as sourceModule from "./src/lib/source";

const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);

function prefixStaticServerFnFetch(prefixPath: string): Plugin | null {
  if (!prefixPath) return null;
  return {
    name: "prefix-static-server-fn-fetch",
    enforce: "pre",
    transform(code, id) {
      if (
        this.environment?.name === "client" &&
        id.includes("@tanstack/start-static-server-functions") &&
        code.includes('return fetch(url, { method: "GET" })')
      ) {
        return code.replace(
          'return fetch(url, { method: "GET" })',
          `return fetch(${JSON.stringify(prefixPath)} + url, { method: "GET" })`,
        );
      }
      return undefined;
    },
  };
}

const { docsLlms, source } = (
  await runnerImport<typeof sourceModule>("./src/lib/source.ts", {
    plugins: [fumadocsMdx()],
    resolve: { tsconfigPaths: true },
  })
).module;

const nitroRoutes = (
  await Promise.all(
    i18n.languages.map(async (locale) =>
      (await docsLlms.files(locale)).map((path) =>
        path.endsWith(".txt") ? prefix(locale) + path : path,
      ),
    ),
  )
).flat();

export default defineConfig({
  base: basePath ? `${basePath}/` : "/",
  environments: { ssr: { build: { target: "node24" } } },
  server: {
    port: 3002,
  },
  plugins: [
    prefixStaticServerFnFetch(basePath),
    fumadocsMdx(),
    tailwindcss(),
    tanstackStart({
      prerender: {
        enabled: true,
        // 各语言的完整路由来自文档源，锚点无需单独预渲染。
        crawlLinks: false,
        failOnError: true,
      },

      pages: [
        ...i18n.languages.map((locale) => ({ path: prefix(locale) || "/" })),
        ...source.getPages().map(({ url }) => ({ path: url })),
        { path: "/api/search" },
      ],
    }),
    react(),
    nitro({
      baseURL: basePath || "/",
      prerender: { routes: nitroRoutes },
    }),
  ],
  resolve: {
    tsconfigPaths: true,
    alias: {
      tslib: "tslib/tslib.es6.js",
    },
  },
});
