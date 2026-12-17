import { rm } from "node:fs/promises";

import { build } from "esbuild";

import manifest from "../package.json" with { type: "json" };

await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: Object.values(manifest.exports).map((entry) => entry.default),
  outbase: "src",
  outdir: "dist",
  bundle: true,
  platform: "neutral",
  target: "es2024",
  format: "esm",
  sourcemap: true,
  packages: "external",
  define: { "import.meta.env.DEV": "false" },
});
