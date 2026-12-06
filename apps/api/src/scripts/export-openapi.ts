import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { AuthInstance } from "@workspace/auth/server";
import type { DbPool } from "@workspace/db";
import type { Redis } from "ioredis";

import { createApp } from "../app";
import { OPENAPI_DOCUMENT_CONFIG } from "../lib/openapi";

const app = createApp({
  pool: {} as DbPool,
  redis: {} as Redis,
  auth: {} as AuthInstance,
});

const document = app.getOpenAPI31Document(OPENAPI_DOCUMENT_CONFIG);
const outputPath = resolve(import.meta.dirname, "../../dist/openapi.json");

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");

console.info(`Exported OpenAPI 3.1 schema to ${outputPath}`);
