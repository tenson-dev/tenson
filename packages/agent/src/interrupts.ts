import { defineInterrupt } from "@tanstack/ai/client";
import { z } from "zod";

// The native decision envelope already carries approved and editedArgs.
const reason = z.strictObject({ reason: z.string().trim().max(200).optional() });
export const approvalSchema = { approve: reason, reject: reason };

export function defineFormInterrupt<
  const Id extends string,
  Payload extends z.ZodObject,
  Response extends z.ZodObject,
>(config: { id: Id; payloadSchema: Payload; responseSchema: Response }) {
  return defineInterrupt(config);
}
