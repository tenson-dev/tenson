import { once } from "node:events";
import { createServer, request } from "node:http";

import { schema } from "@tenson/db";
import {
  DATA_SCOPES,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  PERMISSIONS,
} from "@tenson/shared";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createConfigValues } from "../../src/modules/configs/values";
import { createSettingsReader } from "../../src/modules/settings/reader";
import {
  createS3ObjectStorageClient,
  createFileStorageService,
  type PresignUploadResponseDto,
} from "../../src/modules/storage";
import { overlapRequests } from "../support/attachments";
import { uploadAttachment } from "../support/file-upload";
import { type ApiTestHarness, createApiTestHarness } from "../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../support/rustfs";

describe("Spec 08-01 — S3 presigned upload, HeadObject confirm, and Data Scope controlled download", () => {
  let rustfs: RustFsTestContainer;
  let harness: ApiTestHarness;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  it("signs browser URLs for the public host while using the internal endpoint for S3 operations", async ({
    onTestFinished,
  }) => {
    // Preserve the browser Host so RustFS verifies the signature for the public endpoint.
    const methods: string[] = [];
    const proxy = createServer((incoming, outgoing) => {
      methods.push(incoming.method!);
      const upstream = request(
        rustfs.config.endpoint,
        {
          method: incoming.method,
          path: incoming.url,
          headers: incoming.headers,
        },
        (response) => {
          outgoing.writeHead(response.statusCode!, response.headers);
          response.pipe(outgoing);
        },
      );
      upstream.on("error", (error) => outgoing.destroy(error));
      incoming.pipe(upstream);
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    onTestFinished(() => {
      proxy.close();
    });
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const publicEndpoint = `http://127.0.0.1:${address.port}`;
    const client = createS3ObjectStorageClient({ ...rustfs.config, publicEndpoint });
    const dual = await createApiTestHarness({ seed: true, objectStorage: client });
    try {
      const user = await dual.signIn("admin", "Admin123!");
      const result = await user.json("/api/files/presign-upload", "POST", {
        fileName: "info.txt",
        mimeType: "text/plain",
        sizeBytes: 4,
        bizType: "standalone",
      });
      const { fileId, uploadUrl, headers } = (await result.json()) as PresignUploadResponseDto;
      const upload = new URL(uploadUrl);
      expect(upload.origin).toBe(publicEndpoint);
      expect(upload.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toContain("host");
      const put = await fetch(upload, { method: "PUT", headers, body: "test" });
      expect(put.status).toBe(200);
      const path = `/api/files/${fileId}`;
      expect((await user.json(`${path}/confirm`, "POST")).status).toBe(200);
      for (const action of ["download", "preview"]) {
        const response = await user.request(`${path}/${action}-url`);
        const payload = (await response.json()) as Record<string, string>;
        const url = new URL(payload[`${action}Url`]!);
        expect(url.origin).toBe(publicEndpoint);
        expect(url.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toContain("host");
        const downloaded = await fetch(url);
        expect(downloaded.status).toBe(200);
        expect(await downloaded.text()).toBe("test");
      }
      // Confirmation's HEAD and ranged GET must use the internal endpoint.
      expect(methods).toEqual(["PUT", "GET", "GET"]);
    } finally {
      await dual.dispose();
    }
  });

  it("serializes pending reservations, releases expired capacity and confirms without double charging", async ({
    onTestFinished,
  }) => {
    const admin = await harness.signIn("admin", "Admin123!");
    const limit = (bytes: number) =>
      admin.json("/api/settings/limits", "PATCH", { "sys.storage.maxBytes": bytes });
    expect((await limit(5)).status).toBe(200);
    onTestFinished(async () => {
      await limit(0);
    });
    const reserve = () =>
      admin.json("/api/files/presign-upload", "POST", {
        fileName: "quota.txt",
        mimeType: "text/plain",
        bizType: "standalone",
        sizeBytes: 5,
      });
    const [first, second] = await overlapRequests(harness, "sys_files", reserve, reserve);
    expect(first.status).toBe(201);
    expect(second.status).toBe(400);
    expect(await second.json()).toMatchObject({ messageKey: "errors.storageQuotaExceeded" });
    const { fileId } = (await first.json()) as PresignUploadResponseDto;
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: new Date(0) })
      .where(eq(schema.sysFiles.id, fileId));
    await uploadAttachment(admin, "12345", "quota.txt", { bizType: "standalone" });
    expect((await reserve()).status).toBe(400);
  });

  it("does not publish or sign historical records from the retired upload source", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const id = await uploadAttachment(admin, "legacy", "legacy.txt");
    await harness.db
      .update(schema.sysFiles)
      .set({ bizType: sql`'user_avatar'` })
      .where(eq(schema.sysFiles.id, id));
    const path = `/api/files/${id}`;
    expect((await admin.json(path + "/confirm", "POST")).status).toBe(404);
    for (const action of ["download-url", "preview-url", "upload-status"]) {
      expect((await admin.request(path + "/" + action)).status).toBe(404);
    }
  });

  it("rejects first and repeated confirmation after the attachment deadline", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    for (const alreadyConfirmed of [false, true]) {
      const fileId = await uploadAttachment(admin, "temporary attachment", "temporary.txt", {
        confirm: alreadyConfirmed,
      });
      await harness.db
        .update(schema.sysFiles)
        .set({ expiresAt: new Date() })
        .where(eq(schema.sysFiles.id, fileId));
      expect((await admin.json(`/api/files/${fileId}/confirm`, "POST")).status).toBe(404);
      const download = await admin.request(`/api/files/${fileId}/download-url`);
      expect(download.status).toBe(alreadyConfirmed ? 404 : 409);
    }
  });

  async function createRoleAndUser(params: {
    superAdminSession: Awaited<ReturnType<ApiTestHarness["signIn"]>>;
    deptName: string;
    deptCode: string;
    roleCode: string;
    roleName: string;
    dataScope: "ALL" | "DEPT" | "SELF";
    permissions: string[];
    username: string;
    email: string;
    password: string;
    existingDeptId?: number;
  }) {
    let deptId = params.existingDeptId;
    if (!deptId) {
      const deptRes = await params.superAdminSession.json("/api/departments", "POST", {
        parentId: harness.seeded!.rootDepartment.id,
        name: params.deptName,
        code: params.deptCode,
        sortOrder: 10,
      });
      expect(deptRes.status).toBe(201);
      const deptBody = (await deptRes.json()) as { id: number };
      deptId = deptBody.id;
    }

    const roleRes = await params.superAdminSession.json("/api/roles", "POST", {
      code: params.roleCode,
      name: params.roleName,
      dataScope: params.dataScope,
      permissionCodes: params.permissions,
    });
    expect(roleRes.status).toBe(201);
    const roleBody = (await roleRes.json()) as { id: number };

    const userRes = await params.superAdminSession.json("/api/users", "POST", {
      username: params.username,
      name: params.username,
      email: params.email,
      password: params.password,
      deptId,
      roleIds: [roleBody.id],
    });
    expect(userRes.status).toBe(201);
    const userBody = (await userRes.json()) as { id: string };

    const session = await harness.signIn(params.username, params.password);
    return { deptId, roleId: roleBody.id, userId: userBody.id, session };
  }

  it("rejects disallowed MIME types, extension mismatches, oversized files, and unauthorized users", async () => {
    const adminSession = await harness.signIn("admin", "Admin123!");

    const noPermUser = await createRoleAndUser({
      superAdminSession: adminSession,
      deptName: "无权限测试部",
      deptCode: "no_perm_file_dept",
      roleCode: "file_no_perm_role",
      roleName: "无文件权限角色",
      dataScope: DATA_SCOPES.SELF,
      permissions: [],
      username: "file_noperm",
      email: "file_noperm@example.com",
      password: "Password123!",
    });

    const forbiddenRes = await noPermUser.session.json("/api/files/presign-upload", "POST", {
      fileName: "doc.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1024,
    });
    expect(forbiddenRes.status).toBe(403);
    const unauthorizedDownload = await noPermUser.session.request("/api/files/1/download-url");
    expect(unauthorizedDownload.status).toBe(403);

    const badMimeRes = await adminSession.json("/api/files/presign-upload", "POST", {
      fileName: "run.sh",
      mimeType: "application/x-sh",
      sizeBytes: 128,
    });
    expect(badMimeRes.status).toBe(400);

    const retired = await adminSession.json("/api/files/presign-upload", "POST", {
      fileName: "photo.png",
      mimeType: "image/png",
      bizType: "user_avatar",
      sizeBytes: 128,
    });
    expect(retired.status).toBe(400);

    const mismatchRes = await adminSession.json("/api/files/presign-upload", "POST", {
      fileName: "trojan.exe",
      mimeType: "image/png",
      sizeBytes: 128,
    });
    expect(mismatchRes.status).toBe(400);

    const oversizedRes = await adminSession.json("/api/files/presign-upload", "POST", {
      fileName: "huge.pdf",
      mimeType: "application/pdf",
      sizeBytes: DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES + 1,
    });
    expect(oversizedRes.status).toBe(400);
  });

  it("keeps the original attachment deadline through confirmation and restricts temporary downloads to the uploader", async () => {
    const adminSession = await harness.signIn("admin", "Admin123!");

    const userA = await createRoleAndUser({
      superAdminSession: adminSession,
      deptName: "研发一部",
      deptCode: "file_rd_a",
      roleCode: "file_dept_a_role",
      roleName: "部门文件员A",
      dataScope: DATA_SCOPES.DEPT,
      permissions: [PERMISSIONS.SYSTEM_FILE_UPLOAD, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
      username: "file_user_a",
      email: "file_user_a@example.com",
      password: "Password123!",
    });

    const userAColleague = await createRoleAndUser({
      superAdminSession: adminSession,
      deptName: "研发一部",
      deptCode: "file_rd_a",
      roleCode: "file_dept_a_colleague",
      roleName: "部门文件员A同事",
      dataScope: DATA_SCOPES.DEPT,
      permissions: [PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
      username: "file_user_a2",
      email: "file_user_a2@example.com",
      password: "Password123!",
      existingDeptId: userA.deptId,
    });

    const userB = await createRoleAndUser({
      superAdminSession: adminSession,
      deptName: "财务二部",
      deptCode: "file_fin_b",
      roleCode: "file_dept_b_role",
      roleName: "部门文件员B",
      dataScope: DATA_SCOPES.DEPT,
      permissions: [PERMISSIONS.SYSTEM_FILE_UPLOAD, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
      username: "file_user_b",
      email: "file_user_b@example.com",
      password: "Password123!",
    });

    const payloadBytes = Buffer.from("Hello RustFS private presigned upload!", "utf8");

    // 1. User A requests a presigned PUT URL
    const presignRes = await userA.session.json("/api/files/presign-upload", "POST", {
      fileName: "产品说明.txt",
      mimeType: "text/plain",
      sizeBytes: payloadBytes.byteLength,
      bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
    });
    expect(presignRes.status).toBe(201);
    const presignData = (await presignRes.json()) as {
      fileId: number;
      uploadUrl: string;
      method: "PUT";
      headers: Record<string, string>;
      expiresInSeconds: number;
    };
    expect(presignData.method).toBe("PUT");
    expect(presignData.uploadUrl).toContain(rustfs.config.bucket);

    // 2. Confirm before actual S3 upload fails cleanly (HeadObject returns 404)
    const prematureConfirmRes = await userA.session.json(
      `/api/files/${presignData.fileId}/confirm`,
      "POST",
    );
    expect(prematureConfirmRes.status).toBe(400);

    // 3. Cross-user confirm attempt is rejected with 403
    const crossConfirmRes = await userB.session.json(
      `/api/files/${presignData.fileId}/confirm`,
      "POST",
    );
    expect(crossConfirmRes.status).toBe(403);
    const crossStatus = await userB.session.request(
      `/api/files/${presignData.fileId}/upload-status`,
    );
    expect(crossStatus.status).toBe(403);

    const signed = new URL(presignData.uploadUrl);
    expect(signed.origin).toBe(rustfs.config.endpoint);
    expect(signed.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toContain("content-length");
    const wrongSizePut = await fetch(presignData.uploadUrl, {
      method: "PUT",
      headers: presignData.headers,
      body: Buffer.concat([payloadBytes, Buffer.of(0)]),
    });
    expect(wrongSizePut.status).toBe(403);
    const mismatchConfirmRes = await userA.session.json(
      `/api/files/${presignData.fileId}/confirm`,
      "POST",
    );
    expect(mismatchConfirmRes.status).toBe(400);

    // Only the signed length may be written, and the confirmed bytes must stay immutable.
    const directPut = await fetch(presignData.uploadUrl, {
      method: "PUT",
      headers: presignData.headers,
      body: payloadBytes,
    });
    expect(directPut.ok).toBe(true);

    // Confirmation must not change the upload's existing deadline, even when retried.
    const [pending] = await harness.db
      .select({ expiresAt: schema.sysFiles.expiresAt })
      .from(schema.sysFiles)
      .where(eq(schema.sysFiles.id, presignData.fileId));
    expect(pending?.expiresAt).toBeInstanceOf(Date);
    const pendingDownload = await userA.session.request(
      `/api/files/${presignData.fileId}/download-url`,
    );
    expect(pendingDownload.status).toBe(409);
    const confirmRes = await userA.session.json(`/api/files/${presignData.fileId}/confirm`, "POST");
    expect(confirmRes.status).toBe(200);
    const confirmedFile = (await confirmRes.json()) as {
      id: number;
      status: string;
      sizeBytes: number;
      originalName: string;
      expiresAt: string;
    };
    expect(confirmedFile.status).toBe(FILE_STATUSES.READY);
    const duplicate = await fetch(presignData.uploadUrl, {
      method: "PUT",
      headers: presignData.headers,
      body: payloadBytes,
    });
    expect(duplicate.status).toBe(412);
    expect(confirmedFile.sizeBytes).toBe(payloadBytes.byteLength);
    expect(confirmedFile.originalName).toBe("产品说明.txt");
    expect(confirmedFile.expiresAt).toBe(pending!.expiresAt!.toISOString());
    const repeated = await userA.session.json(`/api/files/${presignData.fileId}/confirm`, "POST");
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual(confirmedFile);

    // A temporary file is private even within the uploader's Department.
    const crossScopeDownload = await userB.session.request(
      `/api/files/${presignData.fileId}/download-url`,
    );
    expect(crossScopeDownload.status).toBe(403);

    const colleagueDownload = await userAColleague.session.request(
      `/api/files/${presignData.fileId}/download-url`,
    );
    expect(colleagueDownload.status).toBe(403);
    const adminDownload = await adminSession.request(
      `/api/files/${presignData.fileId}/download-url`,
    );
    expect(adminDownload.status).toBe(403);
    const ownerDownload = await userA.session.request(
      `/api/files/${presignData.fileId}/download-url`,
    );
    expect(ownerDownload.status).toBe(200);
    const downloadBody = (await ownerDownload.json()) as {
      downloadUrl: string;
      fileName: string;
    };
    expect(downloadBody.fileName).toBe("产品说明.txt");

    const downloaded = await fetch(downloadBody.downloadUrl);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    expect(Buffer.from(await downloaded.arrayBuffer()).toString("utf8")).toBe(
      payloadBytes.toString("utf8"),
    );

    // Existing permanent files still follow the uploader's Department scope.
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: null })
      .where(eq(schema.sysFiles.id, presignData.fileId));
    const legacyPath = `/api/files/${presignData.fileId}/download-url`;
    expect((await userAColleague.session.request(legacyPath)).status).toBe(200);
    expect((await userB.session.request(legacyPath)).status).toBe(403);

    // Excel artifacts can only be signed by their business routes, even for the uploader.
    const storageService = createFileStorageService({
      db: harness.db,
      storage: rustfs.storage,
      settings: createSettingsReader(createConfigValues(harness.db, harness.redis)),
    });
    const privateExport = await storageService.createManagedFileFromStream({
      originalName: "用户导出.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      extension: ".xlsx",
      bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
      deptId: userA.deptId,
      createdBy: userA.userId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      body: Buffer.from("fake-xlsx-bytes", "utf8"),
    });

    const exportPath = `/api/files/${privateExport.id}/download-url`;
    expect((await userA.session.request(exportPath)).status).toBe(404);
    expect((await userAColleague.session.request(exportPath)).status).toBe(404);

    // Audit Log records upload presign, confirm, and controlled download actions
    const auditLogs = await harness.db
      .select({ action: schema.sysAuditLogs.action })
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.userId, userA.userId))
      .orderBy(desc(schema.sysAuditLogs.id));
    const actions = auditLogs.map((row) => row.action);
    expect(actions).toContain("system:file:presign-upload");
    expect(actions).toContain("system:file:confirm-upload");
    expect(actions).toContain("system:file:download");
  });
});
