import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const repoRoot = resolve(import.meta.dirname, "../..");
const plopBinName = process.platform === "win32" ? "plop.cmd" : "plop";
const plopBin = resolve(import.meta.dirname, "node_modules/.bin", plopBinName);
const plopfile = resolve(repoRoot, "plopfile.mjs");

const forwardedArgs = process.argv.slice(2);
const result = spawnSync(plopBin, ["--plopfile", plopfile, ...forwardedArgs], {
  cwd: repoRoot,
  stdio: "inherit",
});

process.exit(result.status ?? 1);
