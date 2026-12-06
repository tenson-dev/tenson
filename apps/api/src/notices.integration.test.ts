import { ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness, type TestSession } from "./test-utils/harness";

describe("Spec 04-04 — Notice lifecycle, HTML XSS sanitization, inbox isolation, idempotent reads & guards (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let rootDeptId: number;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    rootDeptId = harness.seeded!.rootDepartment.id;
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("sanitizes XSS payloads on save, isolates drafts from inbox, supports publish/revoke, and records idempotent read receipts", async () => {
    // Provision a regular authenticated User without notice management permissions
    const createReaderRes = await admin.json("/api/users", "POST", {
      username: "notice_reader",
      name: "普通阅读用户",
      email: "notice_reader@example.com",
      password: "Password123!",
      deptId: rootDeptId,
      roleIds: [],
    });
    expect(createReaderRes.status).toBe(201);
    const reader = await harness.signIn("notice_reader", "Password123!");

    // 1. Create a draft Notice containing dangerous XSS payloads alongside valid rich text
    const createRes = await admin.json("/api/notices", "POST", {
      title: "数据库停机维护公告",
      noticeType: "announcement",
      content: [
        "<h2>维护计划</h2>",
        '<p onclick="alert(1)">今晚 <strong>23:00</strong> 维护。</p>',
        "<script>alert('stored-xss')</script>",
        '<img src="x" onerror="alert(2)" />',
        '<a href="javascript:alert(3)">危险链接</a>',
        '<a href="https://status.example.com" target="_blank">状态页</a>',
        "<table><thead><tr><th>项目</th><th>时间</th></tr></thead><tbody><tr><td>PG</td><td>23:00</td></tr></tbody></table>",
      ].join(""),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      id: number;
      status: string;
      content: string;
      publishedAt: string | null;
    };
    expect(created.status).toBe("draft");
    expect(created.publishedAt).toBeNull();
    expect(created.content).toContain("<h2>维护计划</h2>");
    expect(created.content).toContain("<strong>23:00</strong>");
    expect(created.content).toContain('href="https://status.example.com"');
    expect(created.content).toContain('rel="noopener noreferrer"');
    expect(created.content).toContain("<table>");
    expect(created.content).not.toMatch(/<script/i);
    expect(created.content).not.toMatch(/onerror/i);
    expect(created.content).not.toMatch(/onclick/i);
    expect(created.content).not.toMatch(/javascript:/i);

    // 2. Draft is invisible to User inbox list, detail, and mark-read (returns 404)
    const inboxBeforePublish = await reader.request("/api/notices/inbox");
    expect(inboxBeforePublish.status).toBe(200);
    const inboxBody0 = (await inboxBeforePublish.json()) as {
      items: Array<{ id: number }>;
      unreadCount: number;
    };
    expect(inboxBody0.items.some((item) => item.id === created.id)).toBe(false);
    expect(inboxBody0.unreadCount).toBe(0);

    const draftDetailRes = await reader.request(`/api/notices/inbox/${created.id}`);
    expect(draftDetailRes.status).toBe(404);
    expect(errorResponseSchema.parse(await draftDetailRes.json()).code).toBe(ERROR_CODES.NOT_FOUND);

    expect(
      (await reader.request(`/api/notices/inbox/${created.id}/read`, { method: "POST" })).status,
    ).toBe(404);

    // 3. Publish Notice -> immediately visible in reader inbox with unreadCount = 1
    const publishRes = await admin.request(`/api/notices/${created.id}/publish`, {
      method: "POST",
    });
    expect(publishRes.status).toBe(200);
    const published = (await publishRes.json()) as { status: string; publishedAt: string | null };
    expect(published.status).toBe("published");
    expect(published.publishedAt).toBeTruthy();

    const inboxAfterPublish = await reader.request("/api/notices/inbox?unreadOnly=true");
    expect(inboxAfterPublish.status).toBe(200);
    const inboxBody1 = (await inboxAfterPublish.json()) as {
      items: Array<{ id: number; isRead: boolean; excerpt: string }>;
      unreadCount: number;
    };
    expect(inboxBody1.unreadCount).toBe(1);
    expect(inboxBody1.items).toEqual([expect.objectContaining({ id: created.id, isRead: false })]);

    const detailRes = await reader.request(`/api/notices/inbox/${created.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { content: string; isRead: boolean };
    expect(detail.isRead).toBe(false);
    expect(detail.content).not.toMatch(/<script/i);

    // 4. Mark as read twice -> idempotent, unreadCount drops to 0, admin readCount becomes 1
    const readRes1 = await reader.request(`/api/notices/inbox/${created.id}/read`, {
      method: "POST",
    });
    expect(readRes1.status).toBe(200);
    const readBody1 = (await readRes1.json()) as { read: boolean; unreadCount: number };
    expect(readBody1.read).toBe(true);
    expect(readBody1.unreadCount).toBe(0);

    const readRes2 = await reader.request(`/api/notices/inbox/${created.id}/read`, {
      method: "POST",
    });
    expect(readRes2.status).toBe(200);
    expect(((await readRes2.json()) as { unreadCount: number }).unreadCount).toBe(0);

    const adminDetail = await admin.request(`/api/notices/${created.id}`);
    expect(adminDetail.status).toBe(200);
    expect(((await adminDetail.json()) as { readCount: number }).readCount).toBe(1);

    // 5. Updating content sanitizes new XSS payload as well
    const patchRes = await admin.json(`/api/notices/${created.id}`, "PATCH", {
      content: '<p>更新说明</p><svg onload="alert(9)"></svg>',
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { content: string };
    expect(patched.content).toBe("<p>更新说明</p>");

    // 6. Revoke Notice -> returns to draft and disappears from inbox immediately
    const revokeRes = await admin.request(`/api/notices/${created.id}/revoke`, {
      method: "POST",
    });
    expect(revokeRes.status).toBe(200);
    expect(((await revokeRes.json()) as { status: string }).status).toBe("draft");
    expect((await reader.request(`/api/notices/inbox/${created.id}`)).status).toBe(404);

    // 7. Empty content cannot be published (400)
    const emptyDraftRes = await admin.json("/api/notices", "POST", {
      title: "空正文草稿",
      noticeType: "notice",
      content: "<script>alert(1)</script><p>   </p>",
    });
    expect(emptyDraftRes.status).toBe(201);
    const emptyDraft = (await emptyDraftRes.json()) as { id: number };
    expect(
      (await admin.request(`/api/notices/${emptyDraft.id}/publish`, { method: "POST" })).status,
    ).toBe(400);

    // 8. Delete Notice succeeds
    expect((await admin.request(`/api/notices/${created.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    expect(
      (await admin.request(`/api/notices/${emptyDraft.id}`, { method: "DELETE" })).status,
    ).toBe(200);
  });

  it("enforces system:notice:* permissions on management routes while keeping inbox accessible to authenticated Users", async () => {
    const createUserRes = await admin.json("/api/users", "POST", {
      username: "notice_guest",
      name: "无公告管权用户",
      email: "notice_guest@example.com",
      password: "Password123!",
      deptId: rootDeptId,
      roleIds: [],
    });
    expect(createUserRes.status).toBe(201);
    const guest = await harness.signIn("notice_guest", "Password123!");

    // Inbox is accessible to any authenticated User
    expect((await guest.request("/api/notices/inbox")).status).toBe(200);

    // Management endpoints enforce system:notice:* permissions (403)
    expect((await guest.request("/api/notices")).status).toBe(403);
    expect((await guest.request("/api/notices/1")).status).toBe(403);
    expect(
      (
        await guest.json("/api/notices", "POST", {
          title: "越权草稿",
          noticeType: "notice",
          content: "<p>test</p>",
        })
      ).status,
    ).toBe(403);
    expect((await guest.json("/api/notices/1", "PATCH", { title: "越权改名" })).status).toBe(403);
    expect((await guest.request("/api/notices/1/publish", { method: "POST" })).status).toBe(403);
    expect((await guest.request("/api/notices/1/revoke", { method: "POST" })).status).toBe(403);
    expect((await guest.request("/api/notices/1", { method: "DELETE" })).status).toBe(403);
  });
});
