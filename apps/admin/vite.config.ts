import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";

const apiTarget =
  process.env.API_PROXY_TARGET ?? `http://127.0.0.1:${process.env.API_PORT ?? "3001"}`;

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();
const sentryOrg = process.env.SENTRY_ORG?.trim();
const sentryProject = process.env.SENTRY_PROJECT?.trim();
const sentryRelease = process.env.SENTRY_RELEASE?.trim() || process.env.VITE_SENTRY_RELEASE?.trim();

const plugins: PluginOption[] = [tailwindcss(), tanstackStart(), viteReact()];

if (sentryAuthToken && sentryOrg && sentryProject) {
  plugins.push(
    sentryVitePlugin({
      org: sentryOrg,
      project: sentryProject,
      authToken: sentryAuthToken,
      ...(sentryRelease ? { release: { name: sentryRelease } } : {}),
      sourcemaps: {
        // `@sentry/vite-plugin` v11 replaces `filesToDeleteAfterUpload` with `delete: true`.
        delete: true,
      },
    }),
  );
}

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // 两个包的入口会逐个导入全部图标和日期函数。构建期裁剪，避免 SSR 首次请求遍历数千个模块。
  ssr: { noExternal: ["@hugeicons/core-free-icons", "date-fns"] },
  environments: { ssr: { build: { target: "node24" } } },
  build: {
    sourcemap: "hidden",
  },
  server: {
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: false,
        xfwd: true,
      },
      "/doc": {
        target: apiTarget,
        changeOrigin: false,
        xfwd: true,
      },
      "/reference": {
        target: apiTarget,
        changeOrigin: false,
        xfwd: true,
      },
    },
  },
  plugins,
});
