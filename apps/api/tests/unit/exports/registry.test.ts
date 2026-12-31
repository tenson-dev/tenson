import { buffer } from "node:stream/consumers";

import type { Database } from "@tenson/db";
import { type AuthzSnapshot, EXPORT_BIZ_TYPES, PERMISSIONS } from "@tenson/shared";
import { DEFAULT_REGIONAL_PREFERENCES } from "@tenson/shared/i18n";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createDomainEventBus } from "../../../src/modules/domain-events";
import { coreDomainEvents } from "../../../src/modules/domain-events/core";
import { createExportJobLifecycle } from "../../../src/modules/exports/lifecycle";
import {
  createExportDefinitionRegistry,
  defineExportDefinition,
} from "../../../src/modules/exports/registry";
import { defineExportRequest } from "../../../src/modules/exports/schema";
import { createExportJobsService } from "../../../src/modules/exports/service";
import type { SettingsReader } from "../../../src/modules/settings/reader";
import { parseXlsxResponse } from "../../support/user-export";

const fakeActor: AuthzSnapshot = {
  userId: "u-actor",
  deptId: 1,
  deptPath: "1",
  deptName: "总公司",
  isSuperAdmin: true,
  roleIds: [1],
  roleCodes: ["super_admin"],
  permissions: [PERMISSIONS.SYSTEM_USER_EXPORT],
  dataScopes: [],
};

describe("ExportDefinitionRegistry", () => {
  it("registers, looks up, and guards against duplicate ExportDefinitions", () => {
    const registry = createExportDefinitionRegistry();
    const def = defineExportDefinition({
      bizType: EXPORT_BIZ_TYPES.USERS,
      permission: PERMISSIONS.SYSTEM_USER_EXPORT,
      path: "/api/users/export",
      tag: "Users",
      ...defineExportRequest(z.object({ keyword: z.string().optional() }), z.string().min(1), {
        name: ["name"],
      }),
      dictCodes: [],
      presentation: () => ({
        sheetName: "用户列表",
        columns: [
          { key: "name", header: "姓名", value: (row: { id: string; name: string }) => row.name },
        ],
        buildFileName: () => "test.xlsx",
      }),
      countRows: async () => 1,
      async *iterateBatches() {
        yield [{ id: "a", name: "Alice" }];
      },
    });

    registry.register(def);
    expect(registry.has(EXPORT_BIZ_TYPES.USERS)).toBe(true);
    expect(
      registry.get(EXPORT_BIZ_TYPES.USERS)?.presentation(DEFAULT_REGIONAL_PREFERENCES).sheetName,
    ).toBe("用户列表");
    expect(() => registry.register(def)).toThrow(/already registered/);
  });

  it("branches sync vs async export through ExportDefinitionRegistry without DB/Users coupling", async () => {
    const insertedRow = {
      id: 77,
      bizType: EXPORT_BIZ_TYPES.USERS,
      fileName: "users_async.xlsx",
      queryParams: {
        filters: { keyword: "big" },
        rows: { kind: "filtered" },
        columns: { kind: "standard" },
      },
      preferences: DEFAULT_REGIONAL_PREFERENCES,
      status: "pending" as const,
      totalRows: 12,
      fileId: null,
      errorCode: null,
      errorMessage: null,
      expiresAt: null,
      createdBy: fakeActor.userId,
      createdAt: new Date("2026-12-07T10:00:00.000Z"),
      finishedAt: null,
    };
    const values = vi.fn(() => ({ returning: async () => [insertedRow] }));
    const fakeDb = { insert: () => ({ values }) } as unknown as Database;
    const enqueueSpy = vi.fn(async () => ({ bullJobId: "export-job-77" }));
    const registry = createExportDefinitionRegistry([
      defineExportDefinition({
        bizType: EXPORT_BIZ_TYPES.USERS,
        permission: PERMISSIONS.SYSTEM_USER_EXPORT,
        path: "/api/users/export",
        tag: "Users",
        ...defineExportRequest(z.object({ keyword: z.string().optional() }), z.string().min(1), {
          display: ["name"],
          identity: ["id", "name"],
        }),
        dictCodes: [],
        presentation: () => ({
          sheetName: "用户列表",
          columns: [
            { key: "id", header: "编号", value: (row: { id: string; name: string }) => row.id },
            { key: "name", header: "姓名", value: (row: { id: string; name: string }) => row.name },
          ],
          buildFileName: () => "users_async.xlsx",
        }),
        countRows: async (filters) => (filters.keyword === "big" ? 12 : 2),
        async *iterateBatches() {
          yield [
            { id: "a", name: "Alice" },
            { id: "b", name: "Bob" },
          ];
        },
      }),
    ]);

    const service = createExportJobsService({
      db: fakeDb,
      fileStorage: {} as never,
      lifecycle: createExportJobLifecycle(
        fakeDb,
        {
          queueName: "export-jobs",
          prefix: "bull",
          getQueue: () => ({}) as never,
          enqueue: enqueueSpy,
          close: async () => {},
        },
        createDomainEventBus(coreDomainEvents),
      ),
      registry,
      settings: {
        resolve: async () => ({ source: "default", value: 0 }),
      } as unknown as SettingsReader,
      syncExportMaxRows: 5,
    });

    // Sync path (2 <= 5)
    const syncResult = await service.executeExport(
      EXPORT_BIZ_TYPES.USERS,
      { filters: { keyword: "small" }, rows: { kind: "filtered" }, columns: { kind: "standard" } },
      fakeActor,
      DEFAULT_REGIONAL_PREFERENCES,
    );
    if (syncResult.mode !== "sync") throw new Error("Expected synchronous export");
    expect(syncResult.totalRows).toBe(2);
    expect((await buffer(syncResult.stream)).byteLength).toBeGreaterThan(100);

    const visible = await service.executeExport(
      EXPORT_BIZ_TYPES.USERS,
      {
        filters: {},
        rows: { kind: "filtered" },
        columns: { kind: "visible", ids: ["display", "identity"] },
      },
      fakeActor,
      DEFAULT_REGIONAL_PREFERENCES,
    );
    if (visible.mode !== "sync") throw new Error("Expected a synchronous workbook");
    expect(
      await parseXlsxResponse(new Response(new Uint8Array(await buffer(visible.stream)))),
    ).toMatchObject({
      headers: ["姓名", "编号"],
      rows: [
        ["Alice", "a"],
        ["Bob", "b"],
      ],
    });

    // Async path (12 > 5)
    const asyncResult = await service.executeExport(
      EXPORT_BIZ_TYPES.USERS,
      { filters: { keyword: "big" }, rows: { kind: "filtered" }, columns: { kind: "standard" } },
      fakeActor,
      DEFAULT_REGIONAL_PREFERENCES,
    );
    expect(asyncResult.mode).toBe("async");
    expect(values).toHaveBeenCalledWith({
      bizType: EXPORT_BIZ_TYPES.USERS,
      fileName: insertedRow.fileName,
      queryParams: insertedRow.queryParams,
      createdBy: fakeActor.userId,
      totalRows: 12,
      preferences: DEFAULT_REGIONAL_PREFERENCES,
    });
    expect(enqueueSpy).not.toHaveBeenCalled();
  });
});
