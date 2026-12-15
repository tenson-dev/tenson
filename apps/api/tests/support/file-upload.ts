import type { ClientUploadFileBizType, DataScope, PermissionCode } from "@workspace/shared";
import { strToU8, zipSync } from "fflate";
import { expect } from "vitest";

import type { PresignUploadResponseDto } from "../../src/modules/storage";
import type { ApiTestHarness, TestSession } from "./harness";

export const zipSample = zipSync({ "data.txt": strToU8("archive") });

export async function uploadAttachment(
  session: TestSession,
  contents: string | Uint8Array,
  fileName = "材料.txt",
  {
    mimeType = "text/plain",
    confirm = true,
    bizType,
  }: {
    mimeType?: string;
    confirm?: boolean;
    bizType?: ClientUploadFileBizType;
  } = {},
) {
  const body = Buffer.from(contents);
  const presigned = await session.json("/api/files/presign-upload", "POST", {
    fileName,
    mimeType,
    bizType,
    sizeBytes: body.length,
  });
  expect(presigned.status).toBe(201);
  const { fileId, uploadUrl, headers } = (await presigned.json()) as PresignUploadResponseDto;
  expect((await fetch(uploadUrl, { method: "PUT", headers, body })).ok).toBe(true);
  if (confirm) {
    expect((await session.json(`/api/files/${fileId}/confirm`, "POST")).status).toBe(200);
  }
  return fileId;
}

export function createAttachmentParticipantFactory(harness: ApiTestHarness, admin: TestSession) {
  return async function participant(
    username: string,
    permissionCodes: PermissionCode[],
    dataScope: DataScope = "SELF",
    deptId = harness.seeded!.rootDepartment.id,
    customDeptIds: number[] = [],
  ) {
    const role = await admin.json("/api/roles", "POST", {
      code: username,
      name: username,
      permissionCodes,
      dataScope,
      customDeptIds,
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const password = "Password123!";
    const user = await admin.json("/api/users", "POST", {
      username,
      name: username,
      email: `${username}@example.com`,
      password,
      deptId,
      roleIds: [roleId],
    });
    expect(user.status).toBe(201);
    const { id } = (await user.json()) as { id: string };
    return { id, roleId, session: await harness.signIn(username, password) };
  };
}
