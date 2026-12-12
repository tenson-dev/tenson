import { Readable } from "node:stream";

import type { Database } from "@workspace/db";
import { type AuthzSnapshot, EXPORT_BIZ_TYPES, PERMISSIONS } from "@workspace/shared";
import { DEFAULT_REGIONAL_PREFERENCES } from "@workspace/shared/i18n";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createInMemoryObjectStorageClient } from "../storage/memory";
import { createExportJobLifecycle } from "./lifecycle";
import { createExportDefinitionRegistry, defineExportDefinition } from "./registry";
import { createExportJobsService } from "./service";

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

describe("ExportDefinitionRegistry and InMemoryObjectStorageClient", () => {
  it("registers, looks up, and guards against duplicate ExportDefinitions", () => {
    const registry = createExportDefinitionRegistry();
    const def = defineExportDefinition({
      bizType: EXPORT_BIZ_TYPES.USERS,
      permission: PERMISSIONS.SYSTEM_USER_EXPORT,
      filterSchema: z.object({ keyword: z.string().optional() }),
      dictCodes: [],
      presentation: () => ({
        sheetName: "用户列表",
        columns: [{ key: "name", header: "姓名", value: (row: { name: string }) => row.name }],
        buildFileName: () => "test.xlsx",
      }),
      countRows: async () => 1,
      async *iterateBatches() {
        yield [{ name: "Alice" }];
      },
    });

    registry.register(def);
    expect(registry.has(EXPORT_BIZ_TYPES.USERS)).toBe(true);
    expect(
      registry.get(EXPORT_BIZ_TYPES.USERS)?.presentation(DEFAULT_REGIONAL_PREFERENCES).sheetName,
    ).toBe("用户列表");
    expect(() => registry.register(def)).toThrow(/already registered/);
  });

  it("supports full put/head/delete lifecycle in createInMemoryObjectStorageClient without S3", async () => {
    const storage = createInMemoryObjectStorageClient({ bucket: "mem-test" });
    expect(storage.isConfigured).toBe(true);

    const stream = Readable.from([Buffer.from("hello "), Buffer.from("world")]);
    await storage.uploadStream({
      key: "exports/2026/a.xlsx",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      body: stream,
    });

    const head = await storage.headObject("exports/2026/a.xlsx");
    expect(head.exists).toBe(true);
    if (head.exists) {
      expect(head.sizeBytes).toBe(11);
    }
    expect(storage.getStoredObject("exports/2026/a.xlsx")?.body.toString("utf8")).toBe(
      "hello world",
    );

    const deleted = await storage.deleteObjects(["exports/2026/a.xlsx", "exports/missing.xlsx"]);
    expect(deleted.deletedCount).toBe(1);
    expect(deleted.confirmedKeys).toEqual(new Set(["exports/2026/a.xlsx", "exports/missing.xlsx"]));
    expect((await storage.headObject("exports/2026/a.xlsx")).exists).toBe(false);
  });

  it("branches sync vs async export through ExportDefinitionRegistry without DB/Users coupling", async () => {
    const insertedRow = {
      id: 77,
      bizType: EXPORT_BIZ_TYPES.USERS,
      fileName: "users_async.xlsx",
      queryParams: { keyword: "big" },
      preferences: DEFAULT_REGIONAL_PREFERENCES,
      status: "pending" as const,
      totalRows: 12,
      fileId: null,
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
        filterSchema: z.object({ keyword: z.string().optional() }),
        dictCodes: [],
        presentation: () => ({
          sheetName: "用户列表",
          columns: [{ key: "name", header: "姓名", value: (row: { name: string }) => row.name }],
          buildFileName: () => "users_async.xlsx",
        }),
        countRows: async (filters) => (filters.keyword === "big" ? 12 : 2),
        async *iterateBatches() {
          yield [{ name: "Alice" }, { name: "Bob" }];
        },
      }),
    ]);

    const service = createExportJobsService({
      db: fakeDb,
      fileStorage: {} as never,
      lifecycle: createExportJobLifecycle(fakeDb, {
        queueName: "export-jobs",
        prefix: "bull",
        getQueue: () => ({}) as never,
        enqueue: enqueueSpy,
        close: async () => {},
      }),
      registry,
      syncExportMaxRows: 5,
    });

    // Sync path (2 <= 5)
    const syncResult = await service.executeExport(
      EXPORT_BIZ_TYPES.USERS,
      { keyword: "small" },
      fakeActor,
      DEFAULT_REGIONAL_PREFERENCES,
    );
    expect(syncResult.mode).toBe("sync");
    if (syncResult.mode === "sync") {
      expect(syncResult.totalRows).toBe(2);
      const chunks: Buffer[] = [];
      for await (const chunk of syncResult.stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      expect(Buffer.concat(chunks).byteLength).toBeGreaterThan(100);
    }

    // Async path (12 > 5)
    const asyncResult = await service.executeExport(
      EXPORT_BIZ_TYPES.USERS,
      { keyword: "big" },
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
