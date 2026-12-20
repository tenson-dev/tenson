import { z } from "zod";

import { messageAttachmentSchema } from "./agent-attachments";
export const sandboxLanguage = z.enum(["python", "javascript"]);
export function skillScriptLanguage(path: string): z.output<typeof sandboxLanguage> | undefined {
  if (path.endsWith(".py")) return "python";
  if (/\.(?:js|mjs|cjs)$/.test(path)) return "javascript";
}

export const sandboxExecution = z.object({
  toolCallId: z.string(),
  language: sandboxLanguage,
  ok: z.boolean(),
  exitCode: z.int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().nonnegative(),
  peakMemoryMb: z.number().nonnegative().optional(),
  cpuTimeMs: z.number().nonnegative().optional(),
  outputBytes: z.int().nonnegative(),
  truncated: z.boolean(),
  outputFileCount: z.int().nonnegative(),
  outputFileIds: z.array(z.int().positive()),
  skillSlug: z.string().optional(),
  scriptPath: z.string().optional(),
});
export const sandboxCard = sandboxExecution.extend({
  stdout: z.string(),
  stderr: z.string(),
  threadId: z.string(),
  messageId: z.uuidv4(),
  files: z.array(messageAttachmentSchema.extend({ status: z.literal("ready") })),
});
