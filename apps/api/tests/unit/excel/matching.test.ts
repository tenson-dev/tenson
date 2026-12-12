import { describe, expect, it } from "vitest";

import {
  createImportMatcher,
  prepareImportUpdate,
  verifyImportMatches,
} from "../../../src/modules/imports/matching";

const normalize = (value: string) => value.trim().toUpperCase();
const columns = ["code", "reference"].map((key) => ({
  key,
  header: key,
  unique: { normalize, repeated: (row: number) => String(row) },
}));
const first = { id: 1, version: 17n, inScope: true, code: "P001", reference: "A" };

describe("Excel import matching", () => {
  it("rejects ambiguous, conflicting or out-of-scope hits before any conflict policy can skip them", () => {
    const match = createImportMatcher(
      columns,
      ["code"],
      [
        first,
        { ...first, id: 2, code: "P002", reference: "B" },
        { ...first, id: 3, code: "P003", reference: "C", inScope: false },
        { ...first, id: 4, code: "P004", reference: "D" },
        { ...first, id: 5, code: "p004", reference: "E" },
      ],
    );
    expect(match({ code: "  p001 ", reference: "a" })).toMatchObject({
      kind: "matched",
      target: first,
    });
    expect(match({ code: "P005" })).toEqual({ kind: "create" });
    expect(match({ code: " " })).toEqual({ kind: "missing", key: "code" });
    expect(match({ code: "P003" })).toEqual({ kind: "conflict", key: "code" });
    expect(match({ code: "P004" })).toEqual({ kind: "conflict", key: "code" });
    expect(match({ code: "P001", reference: "B" })).toEqual({ kind: "conflict", key: "reference" });
    expect(match({ code: "P005", reference: "A" })).toEqual({ kind: "conflict", key: "reference" });
  });

  it("compares only parsed writable values, retaining explicit zero and false and ignoring blanks", () => {
    const target = {
      ...first,
      name: "研发平台",
      remark: "内部项目",
      priority: 1,
      enabled: true,
      source: "system",
    };
    const prepare = (cells: Record<string, string>) =>
      prepareImportUpdate(target, ["name", "remark", "priority", "enabled"], cells, (values) => {
        if ("source" in values || "code" in values)
          throw new Error("Immutable input must not be validated");
        return {
          name: values.name,
          remark: values.remark,
          ...(values.priority !== undefined && { priority: Number(values.priority) }),
          ...(values.enabled !== undefined && { enabled: values.enabled === "是" }),
        };
      });
    expect(prepare({ code: "P001", name: "研发平台", remark: "  ", source: "invalid" })).toEqual({
      kind: "unchanged",
      target,
      values: { name: "研发平台" },
    });
    expect(prepare({ priority: "0", enabled: "否" })).toEqual({
      kind: "update",
      target,
      values: { priority: 0, enabled: false },
    });
  });

  it("rejects a changed version without losing bigint precision but re-compares only supplied fields on unchanged rows", () => {
    const target = { ...first, version: 9007199254740992n, name: "研发平台", remark: "内部项目" };
    const edited = { ...target, version: 9007199254740993n, remark: "已修改" };
    const verify = (kind: "update" | "skip" | "unchanged") =>
      verifyImportMatches<"code" | "name", typeof target>(
        [{ key: "code", header: "Code", unique: { normalize, repeated: String } }],
        ["code"],
        [{ kind, target, unique: new Map([["code", "P001"]]), values: { name: "研发平台" } }],
        [edited],
      );
    expect(() => verify("update")).toThrow();
    expect(() => verify("unchanged")).not.toThrow();
    expect(() => verify("skip")).not.toThrow();
  });
});
