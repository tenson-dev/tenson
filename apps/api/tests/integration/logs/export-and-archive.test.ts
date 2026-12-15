import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

import { schema } from "@workspace/db";
import {
  DATA_SCOPES,
  EXPORT_JOB_STATUSES,
  JOB_LOG_STATUSES,
  PERMISSIONS,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { BUILTIN_JOB_HANDLER_KEYS } from "../../../src/modules/jobs/registry";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";
import {
  createInMemoryObjectStorageClient,
  type InMemoryObjectStorageClient,
} from "../../support/in-memory-object-storage";
import { parseXlsxResponse } from "../../support/user-export";

const FIXTURE_ACTION = "fixture:log-export-archive";

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

describe("Audit & Login Log Export and Cold Archive Before Purge", () => {
  let harness: ApiTestHarness | undefined;

  afterEach(async () => {
    await harness?.dispose();
    harness = undefined;
  });

  async function createRoleWithPermissions(
    admin: Awaited<ReturnType<ApiTestHarness["signIn"]>>,
    code: string,
    permissionCodes: string[],
  ): Promise<number> {
    const res = await admin.json("/api/roles", "POST", {
      code,
      name: code,
      dataScope: DATA_SCOPES.ALL,
      permissionCodes,
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: number };
    return created.id;
  }

  async function createScopedUser(
    admin: Awaited<ReturnType<ApiTestHarness["signIn"]>>,
    username: string,
    roleId: number,
  ) {
    const userRes = await admin.json("/api/users", "POST", {
      username,
      name: username,
      email: `${username}@example.com`,
      password: "Password123!",
      deptId: harness!.seeded!.rootDepartment.id,
      roleIds: [roleId],
    });
    expect(userRes.status).toBe(201);
    return harness!.signIn(username, "Password123!");
  }

  it("exports filtered & selected Audit Logs and Login Logs synchronously and enforces permissions", async () => {
    harness = await createApiTestHarness({ seed: true });
    const admin = await harness.signIn("admin", "Admin123!");

    const insertedAudit = await harness.db
      .insert(schema.sysAuditLogs)
      .values([
        {
          action: `${FIXTURE_ACTION}:one`,
          method: "POST",
          path: "/api/fixture/one",
          statusCode: 201,
          durationMs: 12,
          ip: "198.51.100.1",
        },
        {
          action: `${FIXTURE_ACTION}:two`,
          method: "DELETE",
          path: "/api/fixture/two",
          statusCode: 403,
          durationMs: 34,
          ip: "198.51.100.2",
        },
      ])
      .returning({ id: schema.sysAuditLogs.id });

    await harness.db.insert(schema.sysLoginLogs).values([
      {
        username: "export-login-ok",
        status: "success",
        ip: "198.51.100.10",
        userAgent: "TestAgent/1.0",
      },
      {
        username: "export-login-fail",
        status: "failure",
        failReason: "invalid_credentials",
        ip: "198.51.100.11",
        userAgent: "TestAgent/2.0",
      },
    ]);

    // Sync filtered Audit Log export
    const auditRes = await admin.json("/api/logs/audit/export", "POST", {
      filters: { action: FIXTURE_ACTION, sortBy: "createdAt", sortOrder: "desc" },
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
    expect(auditRes.status).toBe(200);
    expect(auditRes.headers.get("content-type")).toContain(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    const parsedAudit = await parseXlsxResponse(auditRes);
    expect(parsedAudit.rows).toHaveLength(2);
    expect(parsedAudit.rows.map((r) => r.join("|")).join("\n")).toContain(`${FIXTURE_ACTION}:one`);
    expect(parsedAudit.rows.map((r) => r.join("|")).join("\n")).toContain(`${FIXTURE_ACTION}:two`);

    // Selected rows + visible columns (actor expands to multiple columns)
    const selectedAuditRes = await admin.json("/api/logs/audit/export", "POST", {
      filters: { sortBy: "createdAt", sortOrder: "desc" },
      rows: { kind: "selected", ids: [insertedAudit[0]!.id] },
      columns: { kind: "visible", ids: ["createdAt", "actor", "action"] },
    });
    expect(selectedAuditRes.status).toBe(200);
    const parsedSelected = await parseXlsxResponse(selectedAuditRes);
    expect(parsedSelected.rows).toHaveLength(1);
    expect(parsedSelected.headers).toHaveLength(5); // createdAt + 3 actor cols + action

    // Sync filtered Login Log export (failure only)
    const loginRes = await admin.json("/api/logs/login/export", "POST", {
      filters: {
        status: "failure",
        keyword: "export-login",
        sortBy: "createdAt",
        sortOrder: "desc",
      },
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
    expect(loginRes.status).toBe(200);
    const parsedLogin = await parseXlsxResponse(loginRes);
    expect(parsedLogin.rows).toHaveLength(1);
    expect(parsedLogin.rows[0]?.join("|")).toContain("export-login-fail");
    expect(parsedLogin.rows[0]?.join("|")).toContain("invalid_credentials");

    // Permission enforcement: user with list permission but without export permission gets 403
    const viewerRoleId = await createRoleWithPermissions(admin, "log_viewer_only", [
      PERMISSIONS.LOG_AUDIT_LIST,
      PERMISSIONS.LOG_LOGIN_LIST,
    ]);
    const viewer = await createScopedUser(admin, "logviewer", viewerRoleId);

    const deniedAudit = await viewer.json("/api/logs/audit/export", "POST", {
      filters: { sortBy: "createdAt", sortOrder: "desc" },
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
    expect(deniedAudit.status).toBe(403);

    const deniedLogin = await viewer.json("/api/logs/login/export", "POST", {
      filters: { sortBy: "createdAt", sortOrder: "desc" },
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
    expect(deniedLogin.status).toBe(403);
  });

  it("falls back to async Export Job for Audit Logs above syncExportMaxRows and enforces owner-only download", async () => {
    const storage = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: storage,
      syncExportMaxRows: 1,
    });
    const worker = harness.exportsModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");
    const exporterRoleId = await createRoleWithPermissions(admin, "audit_exporter", [
      PERMISSIONS.LOG_AUDIT_LIST,
      PERMISSIONS.LOG_AUDIT_EXPORT,
    ]);
    const otherExporter = await createScopedUser(admin, "otherexporter", exporterRoleId);

    await harness.db.insert(schema.sysAuditLogs).values([
      {
        action: `${FIXTURE_ACTION}:async-1`,
        method: "POST",
        path: "/api/fixture/async-1",
        statusCode: 200,
        durationMs: 5,
      },
      {
        action: `${FIXTURE_ACTION}:async-2`,
        method: "POST",
        path: "/api/fixture/async-2",
        statusCode: 200,
        durationMs: 6,
      },
    ]);

    const res = await admin.json("/api/logs/audit/export", "POST", {
      filters: { action: `${FIXTURE_ACTION}:async`, sortBy: "createdAt", sortOrder: "desc" },
      rows: { kind: "filtered" },
      columns: { kind: "standard" },
    });
    expect(res.status).toBe(202);
    const { job } = (await res.json()) as { mode: "async"; job: { id: number } };
    const jobId = job.id;

    await waitForCondition(async () => {
      const [row] = await harness!.db
        .select()
        .from(schema.sysExportJobs)
        .where(eq(schema.sysExportJobs.id, jobId));
      return row?.status === EXPORT_JOB_STATUSES.COMPLETED;
    }, 15_000);

    // Owner can request download URL
    const ownerDl = await admin.request(`/api/exports/${jobId}/download-url`);
    expect(ownerDl.status).toBe(200);

    // Non-owner cannot download another user's Export Job
    const otherDl = await otherExporter.request(`/api/exports/${jobId}/download-url`);
    expect([403, 404]).toContain(otherDl.status);
  });

  async function runCleanupJob(
    testHarness: ApiTestHarness,
    admin: Awaited<ReturnType<ApiTestHarness["signIn"]>>,
  ) {
    const [cleanupJob] = await testHarness.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_LOGS));
    expect(cleanupJob).toBeDefined();

    await admin.json(`/api/monitor/jobs/${cleanupJob!.id}`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.PAUSED,
    });

    const runRes = await admin.json(`/api/monitor/jobs/${cleanupJob!.id}/run`, "POST");
    expect(runRes.status).toBe(202);
    const { bullJobId } = (await runRes.json()) as { bullJobId: string };
    const queue = testHarness.jobsModule.scheduledJobsQueue.getQueue();
    await waitForCondition(async () => {
      const job = await queue.getJob(bullJobId);
      const state = await job?.getState();
      return state === "completed" || state === "failed";
    }, 15_000);

    const [log] = await testHarness.db
      .select()
      .from(schema.sysJobLogs)
      .where(eq(schema.sysJobLogs.jobId, cleanupJob!.id))
      .orderBy(desc(schema.sysJobLogs.id))
      .limit(1);
    expect(log).toBeDefined();
    return log!;
  }

  it("uploads gzipped NDJSON + sha256 manifest to cold storage BEFORE deleting expired Audit & Login Logs", async () => {
    const storage: InMemoryObjectStorageClient = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({ seed: true, objectStorage: storage });
    const worker = harness.jobsModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");

    // Enable cold archive and set short retention window
    const patchRes = await admin.json("/api/settings/retention", "PATCH", {
      "sys.log.auditRetentionDays": 30,
      "sys.log.loginRetentionDays": 30,
      "sys.log.coldArchiveEnabled": true,
      "sys.log.coldArchivePrefix": "compliance/logs",
    });
    expect(patchRes.status).toBe(200);

    const expiredAudit = await harness.db
      .insert(schema.sysAuditLogs)
      .values([
        {
          action: `${FIXTURE_ACTION}:old-1`,
          method: "POST",
          path: "/api/old/1",
          statusCode: 200,
          durationMs: 10,
          createdAt: daysAgo(45),
        },
        {
          action: `${FIXTURE_ACTION}:old-2`,
          method: "POST",
          path: "/api/old/2",
          statusCode: 200,
          durationMs: 11,
          createdAt: daysAgo(40),
        },
      ])
      .returning({ id: schema.sysAuditLogs.id });

    await harness.db.insert(schema.sysAuditLogs).values({
      action: `${FIXTURE_ACTION}:fresh`,
      method: "POST",
      path: "/api/fresh",
      statusCode: 200,
      durationMs: 12,
      createdAt: daysAgo(2),
    });

    await harness.db.insert(schema.sysLoginLogs).values([
      { username: "cold-old-login", status: "success", createdAt: daysAgo(45) },
      { username: "cold-fresh-login", status: "success", createdAt: daysAgo(1) },
    ]);

    const jobLog = await runCleanupJob(harness, admin);
    expect(jobLog.status).toBe(JOB_LOG_STATUSES.SUCCESS);

    // Verify expired rows were deleted while fresh rows remain
    const remainingOldAudit = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, `${FIXTURE_ACTION}:old-1`));
    expect(remainingOldAudit).toHaveLength(0);

    const remainingFreshAudit = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, `${FIXTURE_ACTION}:fresh`));
    expect(remainingFreshAudit).toHaveLength(1);

    const remainingOldLogin = await harness.db
      .select()
      .from(schema.sysLoginLogs)
      .where(eq(schema.sysLoginLogs.username, "cold-old-login"));
    expect(remainingOldLogin).toHaveLength(0);

    const remainingFreshLogin = await harness.db
      .select()
      .from(schema.sysLoginLogs)
      .where(eq(schema.sysLoginLogs.username, "cold-fresh-login"));
    expect(remainingFreshLogin).toHaveLength(1);

    // Verify cold archive objects (.ndjson.gz + .manifest.json with matching sha256)
    const keys = [...storage.objects.keys()];
    const auditArchiveKey = keys.find(
      (k) => k.startsWith("compliance/logs/audit/") && k.endsWith(".ndjson.gz"),
    );
    const auditManifestKey = keys.find(
      (k) => k.startsWith("compliance/logs/audit/") && k.endsWith(".manifest.json"),
    );
    const loginArchiveKey = keys.find(
      (k) => k.startsWith("compliance/logs/login/") && k.endsWith(".ndjson.gz"),
    );
    const loginManifestKey = keys.find(
      (k) => k.startsWith("compliance/logs/login/") && k.endsWith(".manifest.json"),
    );

    expect(auditArchiveKey).toBeDefined();
    expect(auditManifestKey).toBeDefined();
    expect(loginArchiveKey).toBeDefined();
    expect(loginManifestKey).toBeDefined();

    const auditGz = storage.getStoredObject(auditArchiveKey!)!.body;
    const auditManifest = JSON.parse(
      storage.getStoredObject(auditManifestKey!)!.body.toString("utf8"),
    ) as {
      kind: string;
      rowCount: number;
      minId: number;
      maxId: number;
      sha256: string;
      archiveKey: string;
    };
    expect(auditManifest.kind).toBe("audit");
    expect(auditManifest.rowCount).toBe(2);
    expect(auditManifest.minId).toBe(expiredAudit[0]!.id);
    expect(auditManifest.maxId).toBe(expiredAudit[1]!.id);
    expect(auditManifest.archiveKey).toBe(auditArchiveKey);
    expect(auditManifest.sha256).toBe(createHash("sha256").update(auditGz).digest("hex"));

    const auditLines = gunzipSync(auditGz)
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { action: string });
    expect(auditLines.map((row) => row.action)).toEqual([
      `${FIXTURE_ACTION}:old-1`,
      `${FIXTURE_ACTION}:old-2`,
    ]);

    const loginGz = storage.getStoredObject(loginArchiveKey!)!.body;
    const loginManifest = JSON.parse(
      storage.getStoredObject(loginManifestKey!)!.body.toString("utf8"),
    ) as { kind: string; rowCount: number; sha256: string };
    expect(loginManifest.kind).toBe("login");
    expect(loginManifest.rowCount).toBe(1);
    expect(loginManifest.sha256).toBe(createHash("sha256").update(loginGz).digest("hex"));
  });

  it("aborts DB deletion when cold archive upload fails so zero expired logs are lost", async () => {
    const baseStorage = createInMemoryObjectStorageClient();
    const failingStorage = {
      ...baseStorage,
      async putObject() {
        throw new Error("Simulated S3 outage");
      },
      async uploadStream() {
        throw new Error("Simulated S3 outage");
      },
    };
    harness = await createApiTestHarness({ seed: true, objectStorage: failingStorage });
    const worker = harness.jobsModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");
    await admin.json("/api/settings/retention", "PATCH", {
      "sys.log.auditRetentionDays": 30,
      "sys.log.loginRetentionDays": 30,
      "sys.log.coldArchiveEnabled": true,
    });

    await harness.db.insert(schema.sysAuditLogs).values({
      action: `${FIXTURE_ACTION}:must-survive`,
      method: "POST",
      path: "/api/survive",
      statusCode: 200,
      durationMs: 10,
      createdAt: daysAgo(60),
    });
    await harness.db.insert(schema.sysLoginLogs).values({
      username: "must-survive-login",
      status: "failure",
      createdAt: daysAgo(60),
    });

    const jobLog = await runCleanupJob(harness, admin);
    expect(jobLog.status).toBe(JOB_LOG_STATUSES.FAILED);

    // 100% of expired rows must remain untouched!
    const survivingAudit = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, `${FIXTURE_ACTION}:must-survive`));
    expect(survivingAudit).toHaveLength(1);

    const survivingLogin = await harness.db
      .select()
      .from(schema.sysLoginLogs)
      .where(eq(schema.sysLoginLogs.username, "must-survive-login"));
    expect(survivingLogin).toHaveLength(1);
  });

  it("aborts DB deletion when cold archive is enabled but object storage is unconfigured", async () => {
    harness = await createApiTestHarness({ seed: true }); // default objectStorage is unconfigured
    const worker = harness.jobsModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");
    await admin.json("/api/settings/retention", "PATCH", {
      "sys.log.auditRetentionDays": 30,
      "sys.log.coldArchiveEnabled": true,
    });

    await harness.db.insert(schema.sysAuditLogs).values({
      action: `${FIXTURE_ACTION}:unconfigured-s3`,
      method: "POST",
      path: "/api/unconfigured",
      statusCode: 200,
      durationMs: 5,
      createdAt: daysAgo(60),
    });

    const jobLog = await runCleanupJob(harness, admin);
    expect(jobLog.status).toBe(JOB_LOG_STATUSES.FAILED);

    const survivingAudit = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, `${FIXTURE_ACTION}:unconfigured-s3`));
    expect(survivingAudit).toHaveLength(1);
  });

  it("enforces global coldArchiveEnabled=true even when Scheduled Job payload sets coldArchive=false", async () => {
    const storage = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({ seed: true, objectStorage: storage });
    const worker = harness.jobsModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");
    await admin.json("/api/settings/retention", "PATCH", {
      "sys.log.auditRetentionDays": 30,
      "sys.log.loginRetentionDays": 30,
      "sys.log.coldArchiveEnabled": true,
      "sys.log.coldArchivePrefix": "mandatory/logs",
    });

    const [cleanupJob] = await harness.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_LOGS));
    expect(cleanupJob).toBeDefined();

    // Explicitly try to disable coldArchive via Scheduled Job payload
    const patchJobRes = await admin.json(`/api/monitor/jobs/${cleanupJob!.id}`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      payload: { coldArchive: false, dryRun: false },
    });
    expect(patchJobRes.status).toBe(200);

    await harness.db.insert(schema.sysAuditLogs).values({
      action: `${FIXTURE_ACTION}:no-bypass`,
      method: "POST",
      path: "/api/no-bypass",
      statusCode: 200,
      durationMs: 7,
      createdAt: daysAgo(45),
    });

    const jobLog = await runCleanupJob(harness, admin);
    expect(jobLog.status).toBe(JOB_LOG_STATUSES.SUCCESS);

    const keys = [...storage.objects.keys()];
    expect(
      keys.some((k) => k.startsWith("mandatory/logs/audit/") && k.endsWith(".ndjson.gz")),
    ).toBe(true);
    expect(
      keys.some((k) => k.startsWith("mandatory/logs/audit/") && k.endsWith(".manifest.json")),
    ).toBe(true);
  });
});
