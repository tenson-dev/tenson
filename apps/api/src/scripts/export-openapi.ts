import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { createOpenApiDocument } from "../app-routes";

const document = createOpenApiDocument({ includeAgents: true });
const outputPath = resolve(import.meta.dirname, "../../dist/openapi.json");

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");

console.info(`Exported OpenAPI 3.1 schema to ${outputPath}`);
