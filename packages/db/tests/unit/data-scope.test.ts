import { buildDepartmentScopeFilter, explainDataScope } from "@tenson/db";
import type { DataScope } from "@tenson/shared";
import { describe, expect, it } from "vitest";

function actor(...scopes: DataScope[]) {
  return {
    userId: "creator",
    isSuperAdmin: false,
    deptId: 2,
    deptPath: "1.2",
    dataScopes: scopes.map((dataScope, roleId) => ({
      roleId,
      roleCode: String(roleId),
      dataScope,
      customDeptIds: [6],
    })),
  };
}

describe("Data Scope explanations", () => {
  it("distinguishes a missing creator from a mismatch and gives unconditional rules precedence", () => {
    const record = { deptId: 5, deptPath: "1.2.5" };
    const self = actor("SELF");
    expect(explainDataScope(self, record).verdict).toBe("conditional");
    expect(explainDataScope(self, { ...record, createdByUserId: "other" }).verdict).toBe("denied");
    expect(explainDataScope(self, { ...record, createdByUserId: "creator" }).verdict).toBe(
      "allowed",
    );
    const union = explainDataScope(actor("SELF", "CUSTOM", "DEPT", "DEPT_AND_CHILD"), record);
    expect(union.verdict).toBe("allowed");
    expect(union.rules.map((rule) => rule.reason)).toEqual([
      "creator_required",
      "department_mismatch",
      "department_mismatch",
      "department_match",
    ]);
    expect(union.rules.map((rule) => rule.verdict)).toEqual([
      "conditional",
      "denied",
      "denied",
      "allowed",
    ]);
  });
  it("matches exact Departments, rejects broken paths and defaults to deny", () => {
    expect(explainDataScope(actor("DEPT"), { deptId: 2 }).verdict).toBe("allowed");
    expect(explainDataScope(actor("CUSTOM"), { deptId: 6 }).verdict).toBe("allowed");
    expect(
      explainDataScope(actor("DEPT_AND_CHILD"), { deptId: 20, deptPath: "1.20" }).verdict,
    ).toBe("denied");
    expect(
      explainDataScope(
        { ...actor("DEPT_AND_CHILD"), deptPath: "1..2" },
        { deptId: 2, deptPath: "1.2" },
      ).verdict,
    ).toBe("denied");
    expect(explainDataScope(actor(), { deptId: 2 }).verdict).toBe("denied");
    expect(explainDataScope(actor("ALL"), { deptId: 5 }).verdict).toBe("allowed");
    expect(buildDepartmentScopeFilter(actor("ALL"))).toBeUndefined();
  });
});
