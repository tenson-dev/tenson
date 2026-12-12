import { relative, resolve, sep } from "node:path";

import ts from "typescript";

import { repoRoot } from "./workspaces";

export function repoPath(file: string) {
  return relative(repoRoot, file).split(sep).join("/");
}

export function projectConfig(dir: string) {
  const config = ts.getParsedCommandLineOfConfigFile(
    resolve(repoRoot, dir, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(error) {
        throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
      },
    },
  );
  if (!config || config.errors.length) throw new Error(`请检查 ${dir}/tsconfig.json`);
  const files = config.fileNames.filter((file) => repoPath(file).startsWith(dir + "/src/"));
  return { files, options: config.options };
}
