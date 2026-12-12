import { describe, expect, it } from "vitest";

import { buildFieldDiffRows } from "@/components/logs/audit-diff-sheet";

describe("AuditDiffSheet buildFieldDiffRows", () => {
  it("treats nested objects with reordered jsonb keys as unchanged while flagging real changes", () => {
    const rows = buildFieldDiffRows(
      {
        name: "Alice",
        meta: { dept: "eng", role: "admin", nested: { a: 1, b: 2 } },
        removedField: "old",
        count: 1,
      },
      {
        name: "Alice",
        meta: { nested: { b: 2, a: 1 }, role: "admin", dept: "eng" },
        addedField: "new",
        count: 2,
      },
    );

    const byKey = Object.fromEntries(rows.map((row) => [row.key, row.kind]));
    expect(byKey).toEqual({
      addedField: "added",
      count: "changed",
      meta: "unchanged",
      name: "unchanged",
      removedField: "removed",
    });
  });
});
