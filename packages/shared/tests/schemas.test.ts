import {
  DATA_SCOPES,
  ERROR_CODES,
  PERMISSIONS,
  errorResponseSchema,
  measureHealthCheck,
} from "@workspace/shared";
import { describe, expect, it } from "vitest";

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

  it("validates standard error responses", () => {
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
