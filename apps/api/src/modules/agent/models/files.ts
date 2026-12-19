import type { schema } from "@workspace/db";
import OpenAI from "openai";

import type { ModelAccess } from "./connection";
import { clientOptions } from "./runtime";

export const EXPIRES_AFTER_SECONDS = 24 * 60 * 60;

export function openAiFiles(
  access: ModelAccess,
  connection: typeof schema.agentModelConnections.$inferSelect,
  verify: () => Promise<void>,
) {
  // connectionBase in clientOptions also requires the fixed vendor endpoint.
  if (connection.provider !== "openai" || !connection.apiKeyEncrypted)
    throw new Error("Files connection unavailable");
  const target = access.remote(connection);
  return new OpenAI({
    ...clientOptions(target, access.hostsFor(target), verify),
    // A retry of an ambiguous creation could leave a second, untracked copy.
    maxRetries: 0,
    timeout: 15_000,
    logLevel: "off",
    project: null,
    organization: null,
  }).files;
}

export function missingFile(error: unknown) {
  return error instanceof OpenAI.NotFoundError;
}

export function rejectedUpload(error: unknown) {
  return (
    error instanceof OpenAI.APIError &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408
  );
}
