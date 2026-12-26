import { z } from "zod";

import { validationMessage } from "../validation";

export const delegationToolPrefix = "delegate_";
const depthError = validationMessage("validation.agentDelegationDepth");
const limitError = validationMessage("validation.agentDelegationsPerRun");
export const delegationDepth = z.int(depthError).min(1, depthError).max(5, depthError);
export const delegationsPerRun = z.int(limitError).min(1, limitError).max(20, limitError);

// Shared by tool result metadata and the operational Agent Run projection.
// A rejected, unregistered tool must not disclose a guessed Agent Definition.
export const delegationTrace = z.object({
  slug: z.string().max(64).nullable(),
  name: z.string().max(128).nullable(),
  definitionVersionId: z.int().positive().optional(),
  definitionVersionNumber: z.int().positive().optional(),
  modelId: z.string().optional(),
  parentSlug: z.string().max(64),
  depth: z.int().positive(),
  status: z.enum(["completed", "blocked", "failed"]),
  durationMs: z.int().nonnegative(),
  reason: z
    .enum([
      "DELEGATION_FORBIDDEN",
      "DELEGATION_CYCLE_DETECTED",
      "DELEGATION_DEPTH_EXCEEDED",
      "DELEGATION_LIMIT_EXCEEDED",
      "DELEGATION_QUOTA_EXCEEDED",
      "DELEGATION_FAILED",
      "DELEGATION_INVALID_INPUT",
    ])
    .optional(),
});
export const delegationMetadata = z.object({ delegations: delegationTrace.array() });
export type DelegationTrace = z.output<typeof delegationTrace>;
