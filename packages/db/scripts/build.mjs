import { rm } from "node:fs/promises";

import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });

await build({
  entryPoints: [
    "src/index.ts",
    "src/schema/index.ts",
    "src/schema/examples/index.ts",
    "src/custom-types/ltree.ts",
    "src/migrate-cli.ts",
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
