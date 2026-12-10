import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defineConfig, runnerImport } from "vite";

import type * as sourceModule from "./src/lib/source";

const { docsLlms } = (
  await runnerImport<typeof sourceModule>("./src/lib/source.ts", {
    plugins: [fumadocsMdx()],
    resolve: { tsconfigPaths: true },
  })
).module;

const nitroRoutes: string[] = [...(await docsLlms.files())];

export default defineConfig({
  environments: { ssr: { build: { target: "node24" } } },
  server: {
    port: 3002,
  },
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    tanstackStart({
      prerender: {
        enabled: true,
        crawlLinks: true,
        failOnError: true,
      },

      pages: [
        {
          path: "/",
        },
        {
          path: "/docs",
        },
        {
          path: "/api/search",
        },
      ],
    }),
    react(),
    nitro({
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
