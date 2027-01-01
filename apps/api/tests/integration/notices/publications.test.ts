import { schema } from "@tenson/db";
import { PERMISSIONS, REDACTED_VALUE, type RichTextDoc } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { listAuditLogsResponseSchema } from "../../../src/modules/logs/schema";
import { noticeItemSchema, type NoticeItemDto } from "../../../src/modules/notices/schema";
import { createNoticeService } from "../../../src/modules/notices/service";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";
import { writeNoticeUrl } from "../../support/notices";

function content(text: string): RichTextDoc {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

async function noticeResponse(response: Response) {
  expect(response.ok).toBe(true);
  return noticeItemSchema.parse(await response.json());
}

async function adminNotice(admin: TestSession, id: number) {
  return noticeResponse(await admin.request(`/api/notices/${id}`));
}

describe("Notice publication receipts", () => {
  let harness: ApiTestHarness;

  afterEach(async () => {
    await harness?.dispose();
  });

  it("returns one consistent unread page while a Notice is withdrawn", async () => {
    harness = await createApiTestHarness({ seed: true });
    const userId = harness.seeded!.superAdminUserId;
    const notices = createNoticeService(harness.db);
    const draft = await notices.create(
      { title: "放假安排", noticeType: "notice", content: content("放假安排") },
      userId,
    );
    await notices.publish(draft.id, draft.updatedAt, userId);
    const inbox = () => notices.listInbox(userId, { page: 1, pageSize: 10, unreadOnly: true });
    const before = await inbox();
    expect(before).toMatchObject({ total: 1, unreadCount: 1, items: [{ id: draft.id }] });
    expect(before.items[0]).not.toHaveProperty("content");

    // Hold the publisher lookup until the withdrawal commits, so a single page straddles both states.
    const writer = await harness.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("LOCK TABLE sys_users IN ACCESS EXCLUSIVE MODE");
      await writer.query("UPDATE sys_notices SET status = 'revoked' WHERE id = $1", [draft.id]);
      const {
        rows: [backend],
      } = await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const pending = inbox();
      await waitForCondition(async () => {
        const { rows } = await harness.pool.query<{ waiting: boolean }>(
          "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))) AS waiting",
          [backend!.pid],
        );
        return rows[0]?.waiting === true;
      });
      await writer.query("COMMIT");

      const after = await inbox();
      expect(after).toMatchObject({ total: 0, unreadCount: 0, items: [] });
      expect([before, after]).toContainEqual(await pending);
    } catch (error) {
      await writer.query("ROLLBACK");
      throw error;
    } finally {
      writer.release();
    }
  });

  it.each(["1 月 1 日放假", "1 月 2 日放假"])(
    "keeps prior receipts separate when republishing with the text %s",
    async (text) => {
      harness = await createApiTestHarness({ seed: true });
      const admin = await harness.signIn("admin", "Admin123!");
      const { id: userId } = await harness.createUser({
        username: "publication_reader",
        name: "Reader",
        email: "publication_reader@example.test",
        password: "Password123!",
        deptId: harness.seeded!.rootDepartment.id,
      });
      const reader = await harness.signIn("publication_reader", "Password123!");
      const draft = await noticeResponse(
        await admin.json("/api/notices", "POST", {
          title: "放假安排",
          content: content("1 月 1 日放假"),
        }),
      );
      expect(draft).toMatchObject({ publicationNumber: 0, readCount: null });
      const { id } = draft;
      const detail = `/api/notices/inbox/${id}`;
      const mark = (session: TestSession, publicationNumber: number) =>
        session.json(`${detail}/read`, "POST", { publicationNumber });
      const unread = async () =>
        (await reader.request("/api/notices/inbox?unreadOnly=true")).json();
      const publish = (notice: NoticeItemDto) =>
        admin.json(writeNoticeUrl(notice, "publish"), "POST");

      const concurrent = await Promise.all([publish(draft), publish(draft)]);
      expect(concurrent.some((response) => response.ok)).toBe(true);
      const first = await adminNotice(admin, id);
      expect(first).toMatchObject({ id, publicationNumber: 1, readCount: 0 });
      const firstInbox = await unread();
      expect(firstInbox).toMatchObject({
        items: [{ id, publicationNumber: 1, isRead: false, readAt: null }],
        unreadCount: 1,
      });
      expect(firstInbox).not.toHaveProperty("items.0.actionUrl");
      expect(await (await reader.request(detail)).json()).toMatchObject({
        publicationNumber: 1,
        isRead: false,
      });
      expect((await reader.request(`${detail}/read`, { method: "POST" })).status).toBe(400);
      expect((await reader.json(`${detail}/read`, "POST", {})).status).toBe(400);
      expect((await mark(reader, 0)).status).toBe(400);
      expect(await adminNotice(admin, id)).toMatchObject({ readCount: 0 });

      const reads = await Promise.all([mark(reader, 1), mark(reader, 1)]);
      const receipt = (await reads[0].json()) as { readAt: string };
      expect(receipt).toMatchObject({
        noticeId: id,
        publicationNumber: 1,
        readAt: expect.any(String),
        unreadCount: 0,
      });
      expect(await reads[1].json()).toEqual(receipt);
      expect(await (await mark(admin, 1)).json()).toMatchObject({
        publicationNumber: 1,
        unreadCount: 0,
      });
      expect(await adminNotice(admin, id)).toMatchObject({ readCount: 2 });

      const revoked = await noticeResponse(
        await admin.json(writeNoticeUrl(first, "revoke"), "POST"),
      );
      expect(revoked).toMatchObject({ publicationNumber: 1, readCount: null });
      expect((await mark(reader, 1)).status).toBe(404);
      expect(await unread()).toMatchObject({ items: [], unreadCount: 0 });
      const ready =
        text === "1 月 1 日放假"
          ? revoked
          : await noticeResponse(
              await admin.json(writeNoticeUrl(revoked), "PATCH", { content: content(text) }),
            );
      expect(ready).toMatchObject({ publicationNumber: 1, readCount: null });
      const second = await noticeResponse(await publish(ready));
      expect(second).toMatchObject({ id, publicationNumber: 2, readCount: 0 });

      const stale = await mark(reader, 1);
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ messageKey: "errors.noticePublicationChanged" });
      expect(await unread()).toMatchObject({
        items: [{ id, publicationNumber: 2, excerpt: text, isRead: false, readAt: null }],
        total: 1,
        unreadCount: 1,
      });
      expect(await (await reader.request(detail)).json()).toMatchObject({
        publicationNumber: 2,
        content: content(text),
        isRead: false,
        readAt: null,
      });
      expect(await (await admin.request("/api/notices")).json()).toMatchObject({
        items: [{ id, publicationNumber: 2, readCount: 0 }],
      });
      expect(await (await mark(reader, 2)).json()).toMatchObject({
        publicationNumber: 2,
        unreadCount: 0,
      });
      expect(await unread()).toMatchObject({ items: [], total: 0, unreadCount: 0 });
      expect(await (await admin.request(detail)).json()).toMatchObject({
        publicationNumber: 2,
        isRead: false,
      });
      expect(await adminNotice(admin, id)).toMatchObject({ publicationNumber: 2, readCount: 1 });
      expect(await (await admin.request("/api/notices")).json()).toMatchObject({
        items: [{ id, publicationNumber: 2, readCount: 1 }],
      });
      const receipts = await harness.db
        .select()
        .from(schema.sysNoticeReads)
        .where(eq(schema.sysNoticeReads.userId, userId))
        .orderBy(schema.sysNoticeReads.publicationNumber);
      expect(receipts).toMatchObject([
        { noticeId: id, publicationNumber: 1, readAt: new Date(receipt.readAt) },
        { noticeId: id, publicationNumber: 2 },
      ]);
    },
  );

  it("keeps the creator, publisher and revoker distinct and retains both publications in the Audit Log after deletion", async () => {
    harness = await createApiTestHarness({ seed: true });
    const admin = await harness.signIn("admin", "Admin123!");
    const role = await admin.json("/api/roles", "POST", {
      code: "notice_operators",
      name: "公告管理",
      dataScope: "SELF",
      permissionCodes: [
        PERMISSIONS.SYSTEM_NOTICE_LIST,
        PERMISSIONS.SYSTEM_NOTICE_CREATE,
        PERMISSIONS.SYSTEM_NOTICE_UPDATE,
        PERMISSIONS.SYSTEM_NOTICE_PUBLISH,
        PERMISSIONS.SYSTEM_NOTICE_DELETE,
      ],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const operator = async (username: string, name: string) => {
      const response = await admin.json("/api/users", "POST", {
        username,
        name,
        password: "Password123!",
        email: username + "@example.test",
        roleIds: [roleId],
        deptId: harness.seeded!.rootDepartment.id,
      });
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      return { id, name, session: await harness.signIn(username, "Password123!") };
    };
    const creator = await operator("notice_creator", "起草人甲");
    const firstPublisher = await operator("notice_publisher", "发布人乙");
    const secondPublisher = await operator("notice_revoker", "撤回人丙");
    const draft = await noticeResponse(
      await creator.session.json("/api/notices", "POST", {
        title: "放假安排",
        content: content("1 月 1 日放假"),
      }),
    );
    const { id } = draft;
    const created = { createdBy: creator.id, createdByName: creator.name };
    const noRevocation = { revokedBy: null, revokedByName: null, revokedAt: null };
    expect(draft).toMatchObject({
      ...created,
      publishedBy: null,
      publishedByName: null,
      publishedAt: null,
      ...noRevocation,
    });

    const checkAdmin = async (expected: Partial<NoticeItemDto>) => {
      expect(await adminNotice(admin, id)).toMatchObject({ ...created, ...expected });
      expect(await (await admin.request("/api/notices")).json()).toMatchObject({
        items: [{ id, ...created, ...expected }],
      });
    };
    const checkReader = async (publishedByName: string, publishedAt: string | null) => {
      const expected = { id, publishedByName, publishedAt };
      const inbox = await (await creator.session.request("/api/notices/inbox")).json();
      expect(inbox).toMatchObject({ items: [expected] });
      const detail = await (await creator.session.request("/api/notices/inbox/" + id)).json();
      expect(detail).toMatchObject(expected);
      expect(detail).not.toHaveProperty("createdByName");
      expect(detail).not.toHaveProperty("revokedBy");
    };
    const first = await noticeResponse(
      await firstPublisher.session.json(writeNoticeUrl(draft, "publish"), "POST"),
    );
    expect(Date.parse(first.publishedAt!)).toBeGreaterThanOrEqual(Date.parse(draft.createdAt));
    const firstPublication = {
      publishedBy: firstPublisher.id,
      publishedByName: firstPublisher.name,
      publishedAt: first.publishedAt,
      publicationNumber: 1,
    };
    await checkAdmin({ ...firstPublication, ...noRevocation });
    await checkReader(firstPublisher.name, first.publishedAt);
    expect(
      (
        await creator.session.json("/api/notices/inbox/" + id + "/read", "POST", {
          publicationNumber: 1,
        })
      ).status,
    ).toBe(200);
    expect(
      (await secondPublisher.session.json(writeNoticeUrl(draft, "publish"), "POST")).status,
    ).toBe(409);

    const revoked = await noticeResponse(
      await secondPublisher.session.json(writeNoticeUrl(first, "revoke"), "POST"),
    );
    expect(Date.parse(revoked.revokedAt!)).toBeGreaterThan(Date.parse(first.publishedAt!));
    const withdrawn = {
      ...firstPublication,
      revokedBy: secondPublisher.id,
      revokedByName: secondPublisher.name,
      revokedAt: revoked.revokedAt,
    };
    await checkAdmin(withdrawn);
    expect(
      (await firstPublisher.session.json(writeNoticeUrl(revoked, "revoke"), "POST")).status,
    ).toBe(409);
    const edited = await noticeResponse(
      await admin.json(writeNoticeUrl(revoked), "PATCH", { content: content("1 月 2 日放假") }),
    );
    expect(edited).toMatchObject(withdrawn);
    await checkAdmin(withdrawn);

    const second = await noticeResponse(
      await secondPublisher.session.json(writeNoticeUrl(edited, "publish"), "POST"),
    );
    expect(Date.parse(second.publishedAt!)).toBeGreaterThan(Date.parse(revoked.revokedAt!));
    await checkAdmin({
      ...noRevocation,
      publishedBy: secondPublisher.id,
      publishedByName: secondPublisher.name,
      publishedAt: second.publishedAt,
      publicationNumber: 2,
    });
    await checkReader(secondPublisher.name, second.publishedAt);
    const final = await noticeResponse(
      await firstPublisher.session.json(writeNoticeUrl(second, "revoke"), "POST"),
    );
    expect(Date.parse(final.revokedAt!)).toBeGreaterThan(Date.parse(second.publishedAt!));
    expect((await creator.session.json(writeNoticeUrl(final), "DELETE")).status).toBe(200);
    expect((await admin.request("/api/notices/" + id)).status).toBe(404);
    expect(
      await harness.db.$count(schema.sysNoticeReads, eq(schema.sysNoticeReads.noticeId, id)),
    ).toBe(0);

    const list = await admin.request("/api/logs/audit?action=system:notice:");
    const logs = listAuditLogsResponseSchema
      .parse(await list.json())
      .items.filter((log) => log.statusCode < 300 && log.action !== "system:notice:read")
      .sort((a, b) => a.id - b.id);
    const details = await Promise.all(
      logs.map(async (log) => (await admin.request("/api/logs/audit/" + log.id)).json()),
    );
    const initial = { id, status: "draft", publicationNumber: 0, createdBy: creator.id };
    const published = {
      id,
      status: "published",
      publicationNumber: 1,
      publishedBy: firstPublisher.id,
      publishedAt: first.publishedAt,
    };
    const retracted = {
      ...published,
      status: "revoked",
      revokedBy: secondPublisher.id,
      revokedAt: revoked.revokedAt,
    };
    const republished = {
      id,
      status: "published",
      publicationNumber: 2,
      publishedBy: secondPublisher.id,
      publishedAt: second.publishedAt,
      revokedBy: null,
      revokedAt: null,
    };
    const last = {
      ...republished,
      status: "revoked",
      revokedBy: firstPublisher.id,
      revokedAt: final.revokedAt,
    };
    expect(details).toMatchObject([
      {
        action: "system:notice:create",
        userId: creator.id,
        payload: { request: { content: REDACTED_VALUE }, before: null, after: initial },
      },
      {
        action: "system:notice:publish",
        userId: firstPublisher.id,
        payload: { before: initial, after: published },
      },
      {
        action: "system:notice:revoke",
        userId: secondPublisher.id,
        payload: { before: published, after: retracted },
      },
      {
        action: "system:notice:update",
        userId: harness.seeded!.superAdminUserId,
        payload: {
          request: { content: REDACTED_VALUE },
          before: { ...retracted, excerpt: "1 月 1 日放假" },
          after: { ...retracted, excerpt: "1 月 2 日放假" },
        },
      },
      {
        action: "system:notice:publish",
        userId: secondPublisher.id,
        payload: { before: retracted, after: republished },
      },
      {
        action: "system:notice:revoke",
        userId: firstPublisher.id,
        payload: { before: republished, after: last },
      },
      {
        action: "system:notice:delete",
        userId: creator.id,
        payload: { before: last, after: null },
      },
    ]);
    for (const log of logs) {
      expect(Date.parse(log.createdAt)).toBeGreaterThanOrEqual(Date.parse(draft.createdAt));
    }
  });
});
