import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();
const sentryOrg = process.env.SENTRY_ORG?.trim();
const sentryProject = process.env.SENTRY_PROJECT?.trim();
const sentryRelease = process.env.SENTRY_RELEASE?.trim() || process.env.VITE_SENTRY_RELEASE?.trim();

// 这两个入口会逐个导入全部图标和日期函数。开发时预打包，构建时按需裁剪，
// 避免 SSR 首次登录请求逐一加载数千个模块。
const ssrBundledDeps = ["@hugeicons/core-free-icons", "date-fns"];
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

function readEnvKeysFromDir(
  dir: string,
  mode: string,
  predicate: (key: string) => boolean,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const file of [".env", ".env.local", `.env.${mode}`, `.env.${mode}.local`]) {
    const filePath = resolve(dir, file);
    if (!existsSync(filePath)) continue;
    for (const [key, value] of Object.entries(parseEnv(readFileSync(filePath, "utf8")))) {
      if (predicate(key) && value !== undefined) {
        result[key] = value;
      }
    }
  }
  return result;
}

function parsePort(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value?.trim() ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : fallback;
}

const LOCAL_PORT_KEYS = new Set(["ADMIN_PORT", "API_PORT"]);

export default defineConfig(({ mode }) => {
  // Inherit only `VITE_*` variables from repo-root `.env*` without letting root `NODE_ENV=development`
  // override production `vite build` / SSR JSX runtime. Shell env and `apps/admin/.env*` take precedence.
  const rootDir = resolve(import.meta.dirname, "../..");
  const adminViteEnv = readEnvKeysFromDir(import.meta.dirname, mode, (key) =>
    key.startsWith("VITE_"),
  );
  const rootViteEnv = readEnvKeysFromDir(rootDir, mode, (key) => key.startsWith("VITE_"));
  for (const [key, value] of Object.entries(rootViteEnv)) {
    if (process.env[key] === undefined && adminViteEnv[key] === undefined) {
      process.env[key] = value;
    }
  }

  const adminPortEnv = readEnvKeysFromDir(import.meta.dirname, mode, (key) =>
    LOCAL_PORT_KEYS.has(key),
  );
  const rootPortEnv = readEnvKeysFromDir(rootDir, mode, (key) => LOCAL_PORT_KEYS.has(key));
  const adminPort = parsePort(
    process.env.ADMIN_PORT ?? adminPortEnv.ADMIN_PORT ?? rootPortEnv.ADMIN_PORT,
    3000,
  );
  const apiPort = parsePort(
    process.env.API_PORT ?? adminPortEnv.API_PORT ?? rootPortEnv.API_PORT,
    3001,
  );
  const apiTarget = process.env.API_PROXY_TARGET ?? `http://127.0.0.1:${apiPort}`;

  return {
    // CSV 解析器只由预览 Worker 引用。预先优化，避免首次打开 CSV 时开发服务器刷新整个页面。
    optimizeDeps: { include: ["@tenson/ui > papaparse"] },
    resolve: {
      tsconfigPaths: true,
      alias:
        mode === "production"
          ? {
              "@tanstack/ai-client/devtools": resolve(
                import.meta.dirname,
                "src/lib/agent/ai-production.ts",
              ),
            }
          : undefined,
    },
    ssr: { noExternal: ssrBundledDeps },
    environments: {
      ssr: { optimizeDeps: { include: ssrBundledDeps }, build: { target: "node24" } },
    },
    build: {
      sourcemap: "hidden",
    },
    server: {
      port: adminPort,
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
        "/readyz": {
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
    preview: {
      port: adminPort,
    },
    plugins,
  };
});
