import { rm } from "node:fs/promises";

import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });

await build({
  entryPoints: [
    "src/index.ts",
    "src/log-redaction.ts",
    "src/permissions/index.ts",
    "src/data-scope.ts",
    "src/schemas/index.ts",
    "src/settings/index.ts",
    "src/i18n/index.ts",
    "src/i18n/messages/*.ts",
  ],
  outdir: "dist",
  outbase: "src",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  sourcemap: true,
  packages: "external",
});
