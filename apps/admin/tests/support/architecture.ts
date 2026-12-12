import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const forbiddenAuthReference = /\bbetter[- ]auth\b|@workspace\/auth\b/iu;

export function listFiles(dir: string, extensionPattern: RegExp): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = resolve(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...listFiles(fullPath, extensionPattern));
    } else if (extensionPattern.test(entry)) {
      results.push(fullPath);
    }
  }
  return results;
}
