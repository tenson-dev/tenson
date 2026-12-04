import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  DATA_SCOPES,
  ERROR_CODES,
  PERMISSIONS,
  createPaginatedResponseSchema,
  errorResponseSchema,
  measureHealthCheck,
  paginationQuerySchema,
  sortOrderSchema,
} from "./index";

describe("@workspace/shared contracts", () => {
  it("exposes all five canonical Data Scope values", () => {
    expect(DATA_SCOPES).toEqual({
      ALL: "ALL",
      CUSTOM: "CUSTOM",
      DEPT: "DEPT",
      DEPT_AND_CHILD: "DEPT_AND_CHILD",
      SELF: "SELF",
    });
  });

  it("defines canonical colon-delimited Permission codes", () => {
    expect(PERMISSIONS.SYSTEM_USER_LIST).toBe("system:user:list");
    expect(PERMISSIONS.SYSTEM_ROLE_LIST).toBe("system:role:list");
    expect(PERMISSIONS.SYSTEM_DEPT_LIST).toBe("system:dept:list");
  });

  it("applies pagination defaults and coerces query string numbers", () => {
    expect(paginationQuerySchema.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      sortOrder: "desc",
    });

    expect(
      paginationQuerySchema.parse({
        page: "3",
        pageSize: "50",
        sortBy: "createdAt",
        sortOrder: "asc",
      }),
    ).toEqual({
      page: 3,
      pageSize: 50,
      sortBy: "createdAt",
      sortOrder: "asc",
    });
  });

  it("rejects out-of-range pagination values and invalid sort orders", () => {
    expect(() => paginationQuerySchema.parse({ page: 0 })).toThrow();
    expect(() => paginationQuerySchema.parse({ pageSize: 101 })).toThrow();
    expect(() => sortOrderSchema.parse("sideways")).toThrow();
  });

  it("validates paginated response envelopes and standard error responses", () => {
    const schema = createPaginatedResponseSchema(z.object({ id: z.number() }));
    const parsed = schema.parse({
      items: [{ id: 1 }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(parsed.items).toHaveLength(1);

    const error = errorResponseSchema.parse({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: "Invalid input",
      requestId: "req-123",
      details: { field: "page" },
    });
    expect(error.code).toBe("VALIDATION_ERROR");
  });

  it("measures health probes for both healthy and failing checks", async () => {
    const okResult = await measureHealthCheck(async () => {});
    expect(okResult.ok).toBe(true);
    expect(okResult.latencyMs).toBeGreaterThanOrEqual(0);

    const failResult = await measureHealthCheck(async () => {
      throw new Error("connection refused");
    });
    expect(failResult.ok).toBe(false);
    if (!failResult.ok) {
      expect(failResult.error).toBe("connection refused");
    }
  });
});
