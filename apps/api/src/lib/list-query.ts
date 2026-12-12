import { z } from "@hono/zod-openapi";

export const sortOrderSchema = z.enum(["asc", "desc"]);

export function paginationQueryFields(defaultPageSize = 20) {
  return {
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(defaultPageSize),
  };
}
