import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { noticeItemSchema, type NoticeItemDto } from "../../../src/modules/notices/schema";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";
import { writeNoticeUrl } from "../../support/notices";

describe("Notice readers by publication", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let draft: NoticeItemDto;

  beforeEach(async () => {
    harness = await createApiTestHarness({ seed: true });
    admin = await harness.signIn("admin", "Admin123!");
    const response = await admin.json("/api/notices", "POST", {
      title: "放假安排",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "1 月 1 日放假" }] }],
      },
    });
    expect(response.status).toBe(201);
    draft = noticeItemSchema.parse(await response.json());
  });

  afterEach(async () => {
    await harness?.dispose();
  });

  async function changeStatus(notice: NoticeItemDto, action: "publish" | "revoke") {
    const response = await admin.json(writeNoticeUrl(notice, action), "POST");
    expect(response.status).toBe(200);
    return noticeItemSchema.parse(await response.json());
  }

  async function mark(session: TestSession, publicationNumber: number) {
    const response = await session.json(`/api/notices/inbox/${draft.id}/read`, "POST", {
      publicationNumber,
    });
    expect(response.status).toBe(200);
    const receipt = (await response.json()) as { readAt: string };
    expect(receipt.readAt).toEqual(expect.any(String));
    return receipt.readAt;
  }

  it("keeps a Notice unread for the target User during Impersonation", async () => {
    const reader = await harness.createUser({
      username: "notice_target",
      name: "Reader",
      email: "notice-target@example.test",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
    });
    await changeStatus(draft, "publish");
    const start = await admin.json(`/api/users/${reader.id}/impersonate`, "POST");
    expect(start.status).toBe(200);
    admin.applyResponse(start);
    const path = `/api/notices/inbox/${draft.id}`;
    expect((await admin.request(path)).status).toBe(200);
    const blocked = await admin.json(`${path}/read`, "POST", { publicationNumber: 1 });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
    const target = await harness.signIn("notice_target", "Password123!");
    expect(await (await target.request(path)).json()).toMatchObject({
      isRead: false,
      readAt: null,
    });
    await mark(target, 1);
  });

  it("requires Notice list Permission and scopes both the page and its total to visible Users", async () => {
    const department = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "研发部",
    });
    expect(department.status).toBe(201);
    const { id: deptId } = (await department.json()) as { id: number };
    const role = await admin.json("/api/roles", "POST", {
      code: "notice_viewer",
      name: "部门公告查看",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.SYSTEM_NOTICE_LIST],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };

    const createReader = async (username: string, roleIds: number[]) => {
      const response = await admin.json("/api/users", "POST", {
        username,
        name: "同名用户",
        email: `${username}@example.test`,
        password: "Password123!",
        deptId,
        roleIds,
      });
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      return { id, session: await harness.signIn(username, "Password123!") };
    };
    const viewer = await createReader("notice_viewer", [roleId]);
    const reader = await createReader("notice_reader", []);
    await changeStatus(draft, "publish");
    const path = `/api/notices/${draft.id}/readers?publicationNumber=1&pageSize=1`;
    expect((await harness.app.request(path)).status).toBe(401);
    expect((await reader.session.request(path)).status).toBe(403);

    await mark(admin, 1);
    expect(await (await viewer.session.request(path)).json()).toMatchObject({
      items: [],
      readCount: 1,
      total: 0,
      scopeLimited: true,
    });
    const firstReadAt = await mark(viewer.session, 1);
    const secondReadAt = await mark(reader.session, 1);
    expect(await mark(viewer.session, 1)).toBe(firstReadAt);

    expect(await (await viewer.session.request("/api/notices")).json()).toMatchObject({
      items: [{ id: draft.id, readCount: 3 }],
    });
    const firstPage = await viewer.session.request(path);
    expect(firstPage.status).toBe(200);
    expect(await firstPage.json()).toEqual({
      publicationNumber: 1,
      page: 1,
      pageSize: 1,
      readCount: 3,
      total: 2,
      scopeLimited: true,
      items: [
        {
          userId: viewer.id,
          username: "notice_viewer",
          name: "同名用户",
          userArchived: false,
          readAt: firstReadAt,
        },
      ],
    });
    expect(await (await viewer.session.request(`${path}&page=2`)).json()).toMatchObject({
      page: 2,
      total: 2,
      items: [
        { userId: reader.id, username: "notice_reader", name: "同名用户", readAt: secondReadAt },
      ],
    });
    expect(await (await viewer.session.request(`${path}&page=3`)).json()).toMatchObject({
      items: [],
      total: 2,
    });
    expect(await (await admin.request(path)).json()).toMatchObject({
      total: 3,
      scopeLimited: false,
      items: [{ username: "admin" }],
    });

    const inbox = await reader.session.request("/api/notices/inbox");
    const { items } = (await inbox.json()) as { items: unknown[] };
    const detail = await reader.session.request(`/api/notices/inbox/${draft.id}`);
    for (const item of [items[0], await detail.json()]) {
      expect(item).toMatchObject({ id: draft.id, isRead: true, readAt: secondReadAt });
      expect(item).not.toHaveProperty("readCount");
      expect(item).not.toHaveProperty("readers");
      expect(JSON.stringify(item)).not.toContain(viewer.id);
      expect(JSON.stringify(item)).not.toContain("notice_viewer");
    }
  });

  it("rejects stale pages and lists only the current publication, including after unchanged republication", async () => {
    const path = `/api/notices/${draft.id}/readers`;
    const firstPage = `${path}?publicationNumber=1`;
    expect((await admin.request(firstPage)).status).toBe(404);
    const first = await changeStatus(draft, "publish");
    expect((await admin.request(path)).status).toBe(400);
    expect((await admin.request(`${firstPage}&pageSize=101`)).status).toBe(400);
    const firstReadAt = await mark(admin, 1);
    expect(await (await admin.request(firstPage)).json()).toMatchObject({
      items: [{ username: "admin", readAt: firstReadAt }],
      total: 1,
    });
    const revoked = await changeStatus(first, "revoke");
    expect((await admin.request(firstPage)).status).toBe(404);
    await changeStatus(revoked, "publish");
    expect((await admin.request(`${firstPage}&page=2`)).status).toBe(409);
    const current = `${path}?publicationNumber=2`;
    expect(await (await admin.request(current)).json()).toMatchObject({
      publicationNumber: 2,
      items: [],
      total: 0,
      readCount: 0,
    });
    const nextReadAt = await mark(admin, 2);
    expect(await (await admin.request(current)).json()).toMatchObject({
      items: [{ username: "admin", readAt: nextReadAt }],
      total: 1,
      readCount: 1,
    });
  });
});
