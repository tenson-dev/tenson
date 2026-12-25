import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defineConfig, runnerImport } from "vite";

import { i18n, normalizeBasePath, prefix, withBasePath } from "./src/i18n/config.ts";
import type * as sourceModule from "./src/lib/source";

const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);

const { docsLlms, source } = (
  await runnerImport<typeof sourceModule>("./src/lib/source.ts", {
    plugins: [fumadocsMdx()],
    resolve: { tsconfigPaths: true },
  })
).module;

const nitroRoutes = [
  ...(
    await Promise.all(
      i18n.languages.map(async (locale) =>
        (await docsLlms.files(locale)).map((path) =>
          withBasePath(path.endsWith(".txt") ? prefix(locale) + path : path, basePath),
        ),
      ),
    )
  ).flat(),
  withBasePath("/robots.txt", basePath),
  withBasePath("/sitemap.xml", basePath),
];

const prerenderPaths = [
  ...i18n.languages.map((locale) => prefix(locale) || "/"),
  ...source.getPages().map(({ url }) => url),
  "/api/search",
];

export default defineConfig({
  base: basePath ? `${basePath}/` : "/",
  environments: { ssr: { build: { target: "node24" } } },
  server: {
    port: 3002,
  },
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    tanstackStart({
      router: {
        basepath: basePath || "/",
      },
      prerender: {
        enabled: true,
        // 页面清单已完整列出，关闭自动静态路径发现并串行预渲染，避免重名基路径（如 /docs）回读已落盘的 docs/index.html。
        autoStaticPathsDiscovery: false,
        concurrency: 1,
        // 各语言的完整路由来自文档源，锚点无需单独预渲染。
        crawlLinks: false,
        failOnError: true,
      },

      pages: [
        ...prerenderPaths.map((routePath) => ({
          path: withBasePath(routePath, basePath),
        })),
        { path: withBasePath("/404", basePath), prerender: { outputPath: "/404.html" } },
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
