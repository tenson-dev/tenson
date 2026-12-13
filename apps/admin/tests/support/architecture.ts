import { readdirSync } from "node:fs";
import { resolve } from "node:path";

export const forbiddenAuthReference = /\bbetter[- ]auth\b|@workspace\/auth\b/iu;

export function listFiles(dir: string, extensionPattern: RegExp): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && extensionPattern.test(entry.name))
    .map((entry) => resolve(entry.parentPath, entry.name));
}
