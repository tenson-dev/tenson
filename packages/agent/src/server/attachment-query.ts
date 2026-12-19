import type { AttachmentLocation } from "@workspace/shared";
import { z } from "zod";

const page = {
  position: z.int().positive().optional(),
  offset: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(100).optional(),
};
const field = z.union([z.int().positive(), z.string().min(1).max(2_000)]);

export const listAttachments = z.strictObject(page);
export const readAttachment = z.strictObject({
  ...page,
  fileId: z.int().positive(),
  view: z.enum(["sheets", "content"]).optional(),
  sheet: field.optional(),
  columns: z.array(field).min(1).max(100).optional(),
  filters: z
    .array(
      z.strictObject({
        column: field,
        op: z.enum(["eq", "contains", "gt", "gte", "lt", "lte"]),
        value: z.union([z.number(), z.string().max(2_000)]),
      }),
    )
    .max(10)
    .optional(),
  end: z.int().positive().optional(),
  startSeconds: z.number().nonnegative().optional(),
  endSeconds: z.number().positive().optional(),
  keyword: z.string().min(1).max(2_000).optional(),
});

export type AttachmentQuery = z.output<typeof readAttachment>;
export type AttachmentPage = { location: AttachmentLocation; text: string };

export function attachmentPage(
  unit: AttachmentLocation["unit"],
  query: z.output<typeof listAttachments>,
  maxCharacters: number,
) {
  const location: AttachmentLocation = { status: "read", unit, complete: true, positions: [] };
  let text = "";
  function add(position: number, value: string) {
    if (location.next || position < (query.position ?? 1)) return;
    const offset = position === (query.position ?? 1) ? (query.offset ?? 0) : 0;
    const available = maxCharacters - text.length;
    if (location.positions.length >= (query.limit ?? 100) || available < 2) {
      location.next = { position, offset };
      return;
    }
    const record = value.slice(offset);
    // Keep normal records whole. A single very long line can still be
    // addressed again by its position and offset in the redacted record.
    if (record.length > available && text.length) {
      location.next = { position, offset };
      return;
    }
    location.positions.push(position);
    if (record.length <= available) {
      text += record.length === available ? record : record + "\n";
    } else {
      const segment = record.slice(0, available).replace(/\p{Surrogate}$/u, "");
      text += segment;
      location.next = { position, offset: offset + segment.length };
    }
  }
  return {
    location,
    add,
    finish(): AttachmentPage {
      location.complete = !location.next;
      return { location, text };
    },
  };
}
