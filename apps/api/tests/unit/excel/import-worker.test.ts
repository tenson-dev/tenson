import { Readable } from "node:stream";

import { IMPORT_JOB_STATUSES, REALTIME_EVENT_TYPES, type RealtimeEnvelope } from "@tenson/shared";
import type * as BullMQ from "bullmq";
import ExcelJS from "exceljs";
import { expect, it, vi } from "vitest";

import { DomainError } from "../../../src/lib/errors";
import { logger } from "../../../src/lib/infra/observability";
import type { ImportJobQueuePayload } from "../../../src/modules/imports/queue";
import type { ImportDefinition } from "../../../src/modules/imports/service";
import {
  createImportJobsWorker,
  type CreateImportJobsWorkerOptions,
} from "../../../src/modules/imports/worker";
import { projectPermissions } from "../../support/excel-projects/model";

let processJob: (job: { data: ImportJobQueuePayload }) => Promise<unknown>;
vi.mock("bullmq", async (importOriginal) => ({
  ...(await importOriginal<typeof BullMQ>()),
  Worker: class {
    on = vi.fn();
    constructor(_name: string, processor: typeof processJob) {
      processJob = processor;
    }
  },
}));

async function runImport(outcome: "success" | "rollback" | "duplicate") {
  const events: string[] = [];
  const audit = vi.fn().mockRejectedValue(new Error("private query"));
  const job = {
    createdBy: "operator",
    deptId: 7,
    createdAt: new Date(),
    status: IMPORT_JOB_STATUSES.PENDING,
    preferences: { locale: "en-US", timezone: "UTC" },
    module: "projects",
    policy: "error",
    sourceFileId: 1,
    fileName: "projects.xlsx",
  };
  const book = new ExcelJS.Workbook();
  book.addWorksheet("data").addRows([["Code"], ["A"], [outcome === "duplicate" ? "A" : "B"]]);
  const data = await book.xlsx.writeBuffer();
  const limit = vi
    .fn()
    .mockResolvedValueOnce([job])
    .mockResolvedValueOnce([{ id: 1, objectKey: "source" }]);
  const update = () => ({ set: () => ({ where: vi.fn() }) });
  const tx = { update };
  const definition: ImportDefinition<"code", string> = {
    module: job.module,
    path: "/api/projects/import",
    tag: "Projects",
    permission: projectPermissions.import,
    policies: ["error"],
    template: vi.fn(),
    reportName: () => "errors",
    columns: () => [
      {
        key: "code",
        header: "Code",
        required: true,
        unique: { normalize: (value) => value.trim(), repeated: String },
      },
    ],
    preload:
      async () =>
      ({ cells }) =>
        cells.code,
    async commit({ runtime }, { creates }) {
      expect(runtime.db).toBe(tx);
      events.push("write " + creates[0]);
    },
  };
  createImportJobsWorker({
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit }) }) }),
      update,
      insert: () => ({ values: audit }),
    },
    redis: { options: {}, defineCommand: vi.fn() },
    authzService: {
      getSnapshot: async () => ({
        userId: job.createdBy,
        deptId: 7,
        permissions: [definition.permission],
      }),
      async withTransaction(work: (transaction: typeof tx) => Promise<unknown>) {
        const result = await work(tx);
        if (outcome === "rollback") throw DomainError.conflict("errors.importConflict");
        events.push("commit");
        return result;
      },
    },
    fileStorage: { isConfigured: false },
    objectStorage: { readObject: () => Readable.from([Buffer.from(data)]), deleteObject: vi.fn() },
    eventHub: {
      publishToUser(_userId: string, event: RealtimeEnvelope) {
        if (event.type === REALTIME_EVENT_TYPES.IMPORT_PROGRESS) {
          events.push(event.payload.phase + " " + event.payload.processedRows);
        } else if (event.type === REALTIME_EVENT_TYPES.IMPORT_COMPLETED) {
          events.push(event.payload.status);
        }
      },
    },
    definitions: new Map([[job.module, definition]]),
    batchSize: 1,
  } as unknown as CreateImportJobsWorkerOptions);
  using warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  await processJob({ data: { importJobId: 12, module: job.module } });
  expect(audit).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ scope: "imports:worker", importJobId: 12 }),
    expect.any(String),
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private query");
  return events;
}

it("publishes committed progress after commit and completes despite an Audit Log failure", async () => {
  expect(await runImport("success")).toEqual([
    "validating 1",
    "validating 2",
    "committing 0",
    "write A",
    "write B",
    "commit",
    "committing 2",
    "completed",
  ]);
});

it("never broadcasts rolled-back rows even when all chunks finished writing", async () => {
  expect(await runImport("rollback")).toEqual([
    "validating 1",
    "validating 2",
    "committing 0",
    "write A",
    "write B",
    "failed",
  ]);
});

it("reports duplicate values across batches before attempting a write", async () => {
  expect(await runImport("duplicate")).toEqual([
    "validating 1",
    "validating 2",
    "validation_failed",
  ]);
});
