import { schema, seedRbacCore } from "@workspace/db";
import { PERMISSIONS, type DataScope, type PermissionCode } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { describe, expect } from "vitest";

import type { AuditLogDetailDto, AuditLogItemDto } from "../../../src/modules/logs/schema";
import type { FileDownloadUrlResponseDto } from "../../../src/modules/storage";
import { attachmentTest as it, records } from "../../support/attachments";
import { uploadAttachment as upload } from "../../support/file-upload";

describe("Standalone file deletion", () => {
  it("immediately retires a standalone file, preserving only existing download URLs until cleanup", async ({
    admin,
  }) => {
    const name = "retire-me.txt";
    const id = await upload(admin, "original bytes", name, { bizType: "standalone" });
    const path = `/api/files/${id}`;
    const signed = await admin.request(`${path}/download-url`);
    const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
    const accepted = await admin.json(path, "DELETE");
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ id, associationStatus: "pending_cleanup" });
    const pending = {
      id,
      associationStatus: "pending_cleanup",
      canDownload: false,
      canDelete: false,
      expiresAt: expect.any(String),
    };
    expect(await (await admin.request(path)).json()).toMatchObject(pending);
    const list = await admin.request(
      `/api/files?keyword=${name}&associationStatus=pending_cleanup`,
    );
    expect(await list.json()).toMatchObject({ total: 1, items: [pending] });
    expect((await admin.request(`${path}/download-url`)).status).toBe(404);
    expect((await admin.json(`${path}/confirm`, "POST")).status).toBe(404);
    expect((await admin.json(path, "DELETE")).status).toBe(409);
    expect(await (await fetch(downloadUrl)).text()).toBe("original bytes");
  });

  it("keeps a retired standalone file unavailable even on a server behind the deletion clock", async ({
    admin,
    harness,
  }) => {
    const id = await upload(admin, "do not restore", "retired.txt", { bizType: "standalone" });
    const path = `/api/files/${id}`;
    expect((await admin.json(path, "DELETE")).status).toBe(202);
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: new Date(Date.now() + 60_000) })
      .where(eq(schema.sysFiles.id, id));
    expect(await (await admin.request(path)).json()).toMatchObject({
      associationStatus: "pending_cleanup",
      canDownload: false,
      canDelete: false,
    });
    expect((await admin.request(`${path}/download-url`)).status).toBe(404);
    expect((await admin.json(`${path}/confirm`, "POST")).status).toBe(404);
  });

  it("requires both current Permissions and the file Data Scope without granting deletion on reseed", async ({
    admin,
    participant,
    harness,
  }) => {
    const list = PERMISSIONS.SYSTEM_FILE_LIST;
    const remove = PERMISSIONS.SYSTEM_FILE_DELETE;
    const { session, roleId } = await participant("standalone_deleter", [list], "ALL");
    const fileId = await upload(admin, "original", "retire-other.txt", {
      bizType: "standalone",
    });
    const path = `/api/files/${fileId}`;
    const role = `/api/roles/${roleId}`;
    await seedRbacCore(harness.db);
    expect(await (await admin.request(role)).json()).toMatchObject({ permissionCodes: [list] });
    const catalog = await admin.request("/api/permissions");
    const { items } = (await catalog.json()) as { items: { code: string }[] };
    expect(items.filter((item) => item.code === "system:file:delete")).toHaveLength(1);
    const change = async (permissionCodes: PermissionCode[], dataScope: DataScope = "ALL") => {
      const res = await admin.json(role, "PATCH", { permissionCodes, dataScope });
      expect(res.status).toBe(200);
    };
    expect(await (await session.request(path)).json()).toMatchObject({ canDelete: false });
    expect((await session.json(path, "DELETE")).status).toBe(403);
    await change([remove]);
    expect((await session.json(path, "DELETE")).status).toBe(403);
    await change([list, remove], "SELF");
    expect((await session.json(path, "DELETE")).status).toBe(404);
    await change([list, remove]);
    expect(
      await (await session.request("/api/files?keyword=retire-other.txt")).json(),
    ).toMatchObject({
      items: [{ id: fileId, canDelete: true, canDownload: false }],
    });
    await change([list]);
    expect((await session.json(path, "DELETE")).status).toBe(403);
  });

  it("audits a retried cross-User deletion once and preserves the uploader during Impersonation", async ({
    admin,
    participant,
    harness,
  }) => {
    const { id: userId } = await participant(
      "impersonated_deleter",
      [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DELETE],
      "ALL",
    );
    const fileId = await upload(admin, "private original contents", "audited.txt", {
      bizType: "standalone",
    });
    const path = `/api/files/${fileId}`;
    const operator = await harness.signIn("admin", "Admin123!");
    const start = await operator.json(`/api/users/${userId}/impersonate`, "POST");
    expect(start.status).toBe(200);
    operator.applyResponse(start);
    const headers = { "Idempotency-Key": "delete-original" };
    expect((await operator.json(path, "DELETE", undefined, headers)).status).toBe(202);
    expect((await operator.json(path, "DELETE", undefined, headers)).status).toBe(202);
    const logs = await admin.request(
      `/api/logs/audit?userId=${userId}&action=system:file:delete&statusCode=202`,
    );
    const entries = (await logs.json()) as { items: AuditLogItemDto[] };
    expect(entries.items).toHaveLength(1);
    expect(entries.items[0]).toMatchObject({
      userId,
      impersonatedBy: harness.seeded!.superAdminUserId,
      path,
      hasDiff: true,
    });
    const detail = await admin.request(`/api/logs/audit/${entries.items[0]!.id}`);
    const { payload } = (await detail.json()) as AuditLogDetailDto;
    const original = {
      id: fileId,
      createdBy: harness.seeded!.superAdminUserId,
      bizType: "standalone",
    };
    expect(payload).toMatchObject({
      before: { ...original, expiresAt: null },
      after: { ...original, expiresAt: expect.any(String) },
    });
    expect(JSON.stringify(payload)).not.toMatch(
      /private original contents|https?:|X-Amz-|objectKey/i,
    );
  });

  it("protects all references, even records hidden from the uploader, without a Super Admin override", async ({
    admin,
    participant,
    harness,
  }) => {
    const { session } = await participant("protected_owner", [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DELETE,
    ]);
    const id = await upload(session, "in use", "shared-original.txt", { bizType: "standalone" });
    const path = `/api/files/${id}`;
    expect(await (await session.request(path)).json()).toMatchObject({ canDelete: true });
    const recordNo = "RESTRICTED-REFERENCE";
    const created = await admin.json(records, "POST", { recordNo, supplements: [] });
    expect(created.status).toBe(201);
    const { id: recordId } = (await created.json()) as { id: number };
    await harness.db.insert(schema.sysAttachments).values({
      fileId: id,
      entityType: "attachment_example",
      entityId: String(recordId),
      field: "supplements",
      linkedBy: harness.seeded!.superAdminUserId,
      sortOrder: 0,
    });
    const actual = await (await session.request(path)).json();
    expect(actual).toMatchObject({
      associationStatus: "linked",
      canDelete: false,
      references: [],
      referenceCount: 0,
    });
    expect(JSON.stringify(actual)).not.toContain(recordNo);
    for (const user of [session, admin]) {
      const response = await user.json(path, "DELETE");
      expect(response.status).toBe(409);
      const reason = await response.json();
      expect(reason).toMatchObject({ messageKey: "errors.fileInUse" });
      expect(JSON.stringify(reason)).not.toMatch(/RESTRICTED-REFERENCE|supplements|referenceCount/);
    }
    expect(await (await admin.request(path)).json()).toMatchObject({
      expiresAt: null,
      canDelete: false,
      references: [{ recordNo }],
    });
  });

  it("never accepts an unconfirmed upload or a temporary business attachment for manual deletion", async ({
    admin,
  }) => {
    const unconfirmed = await upload(admin, "pending", "pending.txt", {
      bizType: "standalone",
      confirm: false,
    });
    const local = await upload(admin, "temporary");
    for (const other of [local, unconfirmed]) {
      expect((await admin.json(`/api/files/${other}`, "DELETE")).status).toBe(404);
    }
  });
});
