import { z } from "zod";

export const userStatusChangeSchema = z.strictObject({
  banned: z.boolean(),
  banReason: z.string().trim().max(200).optional(),
});

const target = z.strictObject({ id: z.string().min(1), username: z.string().min(1) });
export const userStatusProposal = {
  name: "updateUserStatus",
  description:
    "Propose the selected User status change for human review. Copy id and username exactly.",
  inputSchema: target.extend(userStatusChangeSchema.shape),
} as const;

export const userStatusForm = {
  id: "userStatusScope",
  payloadSchema: z.strictObject({
    users: z
      .array(target.extend({ name: z.string(), banned: z.boolean() }))
      .min(1)
      .max(10),
  }),
  responseSchema: z.strictObject({ id: target.shape.id, banned: z.boolean() }),
} as const;
