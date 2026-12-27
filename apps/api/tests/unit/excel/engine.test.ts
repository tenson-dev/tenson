import type { DatabaseTransaction } from "@tenson/db";
import { assert, expect, it, vi } from "vitest";

import { createExcelDictTranslator } from "../../../src/modules/excel";
import {
  availablePolicies,
  buildHeaderAliases,
  createImportValidator,
} from "../../../src/modules/imports/engine";
import { createImportRoutes } from "../../../src/modules/imports/route";
import type { ImportBatch } from "../../../src/modules/imports/service";
import { createProjectImportDefinition } from "../../support/excel-projects/import";
import { projectPermissions } from "../../support/excel-projects/model";

const actor: ImportBatch["actor"] = {
  userId: "operator",
  deptId: 7,
  deptPath: null,
  deptName: null,
  isSuperAdmin: false,
  roleIds: [],
  roleCodes: [],
  dataScopes: [],
  permissions: [projectPermissions.import],
};

it("rejects an update policy without matching.update at registration", () => {
  const definition = createProjectImportDefinition();
  assert.isDefined(definition.matching);
  Reflect.deleteProperty(definition.matching, "update");
  expect(() => createImportRoutes(definition)).toThrow("matching.update");
});

it("normalizes candidates per batch and remembers duplicates across validation batches", async () => {
  const definition = createProjectImportDefinition();
  assert.isDefined(definition.matching);
  const aliases = buildHeaderAliases(definition);
  expect(aliases.get(definition.columns("ja-JP")[0]!.header.toLowerCase())).toBe("code");
  const candidates: string[][] = [];
  definition.matching.load = async (_, source) => {
    candidates.push(source.candidates("code"));
    return [];
  };
  definition.preload = async () => (_, report) => {
    report("name", "invalid name");
    return undefined;
  };
  const batch = { actor, locale: "en-US", policy: "error" } as ImportBatch;
  const validate = createImportValidator(definition, definition.columns(batch.locale));
  await validate(batch, [{ rowNumber: 2, cells: { code: " A " } }]);
  const { errors, failedRows } = await validate(batch, [
    { rowNumber: 3, cells: { code: "A" } },
    { rowNumber: 4, cells: { code: " A " } },
  ]);
  expect(candidates).toEqual([["A"], ["A"]]);
  expect(errors.map(({ field }) => field)).toEqual(["code", "name", "code", "name"]);
  expect(failedRows).toHaveLength(2);
  expect(failedRows[1]?.errorSummary).toContain("2");
});

it("plans only permitted changes and rejects loss of edit Permission in the locked Authorization Snapshot", async () => {
  const definition = createProjectImportDefinition();
  assert.isDefined(definition.matching);
  const current = { ...actor, permissions: [projectPermissions.import, projectPermissions.update] };
  expect(availablePolicies(definition, actor)).toEqual(["error", "skip"]);
  expect(availablePolicies(definition, current)).toContain("update");
  const getLockedSnapshot = vi.fn().mockResolvedValue(actor);
  const batch: ImportBatch = {
    actor: current,
    locale: "en-US",
    policy: "update",
    runtime: { authzService: { getLockedSnapshot } } as unknown as ImportBatch["runtime"],
    dictionaries: createExcelDictTranslator({}),
  };
  definition.preload = async () => () => {
    throw new Error("Matched rows must not enter create validation");
  };
  definition.matching.load = async () =>
    ["A", "B"].map((code, id) => ({
      code,
      id,
      version: 1n,
      inScope: true,
      name: "same",
      remark: null,
      reference: null,
      deptId: 7,
      createdBy: "operator",
      updatedAt: "",
      deleted: false,
      priority: 1,
      enabled: true,
      source: "internal",
    }));
  const validate = createImportValidator(definition, definition.columns(batch.locale));
  const { result, plan } = await validate(batch, [
    { rowNumber: 2, cells: { code: "A", name: "new", source: "external" } },
    { rowNumber: 3, cells: { code: "B", name: "same" } },
  ]);
  expect(result).toMatchObject({ updatedCount: 1, skippedCount: 1, importedCount: 1 });
  expect(plan.matches[0]?.values).toEqual({ name: "new" });
  await expect(plan.authorize({} as DatabaseTransaction)).rejects.toMatchObject({ status: 409 });
});
