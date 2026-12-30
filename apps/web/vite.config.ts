import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defineConfig, runnerImport } from "vite";

import workspace from "../../package.json" with { type: "json" };
import { i18n, normalizeBasePath, prefix, withBasePath } from "./src/i18n/config.ts";
import type * as openapiModule from "./src/lib/openapi";
import type * as sourceModule from "./src/lib/source";

const basePath = normalizeBasePath(process.env.VITE_BASE_PATH);

const [{ docsLlms, source }, { getApiReferenceSlugs }] = await Promise.all([
  runnerImport<typeof sourceModule>("./src/lib/source.ts", {
    plugins: [fumadocsMdx()],
    resolve: { tsconfigPaths: true },
  }).then((m) => m.module),
  runnerImport<typeof openapiModule>("./src/lib/openapi.ts", {
    resolve: { tsconfigPaths: true },
  }).then((m) => m.module),
]);

const apiSlugs = getApiReferenceSlugs();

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
  ...i18n.languages.flatMap((locale) => [
    prefix(locale) || "/",
    `${prefix(locale)}/api-reference`,
    ...apiSlugs.map((slug) => `${prefix(locale)}/api-reference/${slug}`),
  ]),
  ...source.getPages().map(({ url }) => url),
  "/api/search",
];

export default defineConfig({
  // 仅注入公开版本号，避免将根包的个人信息带入浏览器模块。
  define: { __TENSON_VERSION__: JSON.stringify(workspace.version) },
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
      hooks: {
        async compiled({ options }) {
          if (!basePath) return;
          // Nitro 预渲染和最终构建都会触发此钩子，始终从源文件生成，避免叠加部署前缀。
          const redirects = await readFile(new URL("./public/_redirects", import.meta.url), "utf8");
          await writeFile(
            join(options.output.publicDir, "_redirects"),
            redirects.replace(/(^| )\//gmu, (_, space) => `${space}${basePath}/`),
          );
          const headers = await readFile(new URL("./public/_headers", import.meta.url), "utf8");
          await writeFile(
            join(options.output.publicDir, "_headers"),
            headers.replace(/^\//gmu, () => `${basePath}/`),
          );
        },
      },
    }),
  ],
  resolve: {
    tsconfigPaths: true,
    alias: {
      tslib: "tslib/tslib.es6.js",
    },
  },
});
