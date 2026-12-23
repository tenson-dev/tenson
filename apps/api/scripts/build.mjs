import { copyFile, rm } from "node:fs/promises";

import { build } from "esbuild";

// Clean only compiled JS/map outputs so `dist/openapi.json` (owned by `@tenson/api#openapi:export`) is preserved.
await Promise.all([
  rm("dist/index.js", { force: true }),
  rm("dist/index.js.map", { force: true }),
  rm("dist/worker.js", { force: true }),
  rm("dist/worker.js.map", { force: true }),
  rm("dist/server-main.js", { force: true }),
  rm("dist/server-main.js.map", { force: true }),
  rm("dist/worker-main.js", { force: true }),
  rm("dist/worker-main.js.map", { force: true }),
  rm("dist/scripts", { recursive: true, force: true }),
]);

/**
 * Keeps `await import("./server-main")` in `src/index.ts` and `await import("./worker-main")` in
 * `src/worker.ts` as external dynamic imports pointing to `./server-main.js` and `./worker-main.js`.
 * Without this, esbuild hoists `pg`, `ioredis`, and `node:http` imports to the top of `dist/index.js`,
 * bypassing the ESM instrumentation hook registered by `initTelemetry()`.
 */
const preserveLazyBootstrapPlugin = {
  name: "preserve-lazy-bootstrap",
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\/(server-main|worker-main)$/ }, (args) => {
      if (
        args.kind === "dynamic-import" &&
        (args.importer.endsWith("/src/index.ts") ||
          args.importer.endsWith("\\src\\index.ts") ||
          args.importer.endsWith("/src/worker.ts") ||
          args.importer.endsWith("\\src\\worker.ts"))
      ) {
        return { path: `${args.path}.js`, external: true };
      }
      return undefined;
    });
  },
};

await build({
  entryPoints: [
    "src/index.ts",
    "src/worker.ts",
    "src/server-main.ts",
    "src/worker-main.ts",
    "src/scripts/seed.ts",
    "src/scripts/recover-admin.ts",
    "src/scripts/reencrypt-fields.ts",
  ],
  outdir: "dist",
  outbase: "src",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  packages: "external",
  plugins: [preserveLazyBootstrapPlugin],
});

await copyFile("src/modules/sessions/password-worker.mjs", "dist/password-worker.mjs");
