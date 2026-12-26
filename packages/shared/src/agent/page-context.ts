import { z } from "zod";

export const AGENT_PAGE_CONTEXT_MAX_FILTERS = 12;
export const AGENT_PAGE_CONTEXT_MAX_SELECTED_IDS = 50;
export const AGENT_PAGE_CONTEXT_MAX_TITLE_LENGTH = 120;
export const AGENT_PAGE_CONTEXT_MAX_FILTER_VALUE_LENGTH = 160;
export const AGENT_PAGE_CONTEXT_MAX_SELECTED_ID_LENGTH = 128;
export const AGENT_PAGE_CONTEXT_MAX_BYTES = 4096;

const pageKeySchema = z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/);
const filterKeySchema = z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{0,63}$/);
const filterValueSchema = z.union([
  z.string().max(AGENT_PAGE_CONTEXT_MAX_FILTER_VALUE_LENGTH),
  z.number(),
  z.boolean(),
]);

const textEncoder = new TextEncoder();

export const agentPageContextSchema = z
  .strictObject({
    pageKey: pageKeySchema,
    title: z.string().trim().min(1).max(AGENT_PAGE_CONTEXT_MAX_TITLE_LENGTH),
    filters: z
      .record(filterKeySchema, filterValueSchema)
      .refine((record) => Object.keys(record).length <= AGENT_PAGE_CONTEXT_MAX_FILTERS)
      .optional(),
    selectedIds: z
      .array(z.string().min(1).max(AGENT_PAGE_CONTEXT_MAX_SELECTED_ID_LENGTH))
      .max(AGENT_PAGE_CONTEXT_MAX_SELECTED_IDS)
      .optional(),
  })
  .superRefine((context, issueCtx) => {
    if (textEncoder.encode(JSON.stringify(context)).byteLength > AGENT_PAGE_CONTEXT_MAX_BYTES) {
      issueCtx.addIssue({
        code: "custom",
        message: "Page context exceeds maximum allowed size",
      });
    }
  });

export type AgentPageContext = z.output<typeof agentPageContextSchema>;
