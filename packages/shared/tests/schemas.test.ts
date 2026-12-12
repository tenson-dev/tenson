import {
  createConfigKeySchema,
  createDictCodeSchema,
  createScheduledJobTextFields,
  DATA_SCOPES,
  ERROR_CODES,
  PERMISSIONS,
  errorResponseSchema,
  measureHealthCheck,
  optionalRemarkInputSchema,
  remarkFieldSchema,
} from "@workspace/shared";
import { describe, expect, it } from "vitest";

describe("@workspace/shared contracts", () => {
  it("counts spaces in a form remark and trims them before checking the API limit", () => {
    const full = "字".repeat(500);
    expect(remarkFieldSchema.parse(full)).toBe(full);
    expect(() => remarkFieldSchema.parse(` ${full}`)).toThrow("validation.remarkMax");
    expect(optionalRemarkInputSchema.parse(` ${full} `)).toBe(full);
    expect(() => optionalRemarkInputSchema.parse(`${full}字`)).toThrow("validation.remarkMax");
    expect(optionalRemarkInputSchema.parse("  ")).toBe("");
    expect(optionalRemarkInputSchema.parse(null)).toBeNull();
    expect(optionalRemarkInputSchema.parse(undefined)).toBeUndefined();
  });

  it("preserves the Scheduled Job name prompts and trims the schedule before validation", () => {
    const form = createScheduledJobTextFields("validation.jobNamePrompt");
    const api = createScheduledJobTextFields("validation.jobNameRequired");
    expect(() => form.name.parse("  ")).toThrow("validation.jobNamePrompt");
    expect(() => api.name.parse("  ")).toThrow("validation.jobNameRequired");
    expect(api.jobGroup.parse(" default ")).toBe("default");
    expect(() => api.jobGroup.parse("a".repeat(51))).toThrow("validation.jobGroupMax");
    expect(form.cronExpression.parse(" */5 * * * * ")).toBe("*/5 * * * *");
    expect(() => form.cronExpression.parse(" ")).toThrow("validation.cronRequired");
  });

  it("trims codes and keeps Dictionary and System Config formats and error messages distinct", () => {
    const code = createDictCodeSchema("validation.dictionaryCodeStart");
    const key = createConfigKeySchema("validation.configKeyFormat");
    expect(code.parse("  order_status  ")).toBe("order_status");
    expect(key.parse("  Order.status-v1  ")).toBe("Order.status-v1");
    expect(() => code.parse("Order.status-v1")).toThrow("validation.dictionaryCodeStart");
    expect(() => key.parse("1order")).toThrow("validation.configKeyFormat");
    expect(code.safeParse("a".repeat(65)).success).toBe(false);
    expect(key.safeParse("a".repeat(100)).success).toBe(true);
    expect(key.safeParse("a".repeat(101)).success).toBe(false);
  });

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
