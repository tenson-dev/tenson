import { migrateDatabase, schema } from "@workspace/db";
import { migrateTestDatabaseThrough } from "@workspace/db/testing";
import { REALTIME_EVENT_TYPES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { seedSystem } from "./lib/seed";
import { noticeItemSchema, type NoticeItemDto } from "./modules/notices/schema";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "./test-utils/harness";

function content(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

function writePath(notice: NoticeItemDto, suffix = "") {
  return `/api/notices/${notice.id}${suffix}?expectedUpdatedAt=${encodeURIComponent(notice.updatedAt)}`;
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
      const publish = (notice: NoticeItemDto) => admin.json(writePath(notice, "/publish"), "POST");

      const concurrent = await Promise.all([publish(draft), publish(draft)]);
      expect(concurrent.some((response) => response.ok)).toBe(true);
      const first = await adminNotice(admin, id);
      expect(first).toMatchObject({ id, publicationNumber: 1, readCount: 0 });
      expect(await unread()).toMatchObject({
        items: [{ id, publicationNumber: 1, isRead: false, readAt: null }],
        unreadCount: 1,
      });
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

      const revoked = await noticeResponse(await admin.json(writePath(first, "/revoke"), "POST"));
      expect(revoked).toMatchObject({ publicationNumber: 1, readCount: null });
      expect((await mark(reader, 1)).status).toBe(404);
      expect(await unread()).toMatchObject({ items: [], unreadCount: 0 });
      const ready =
        text === "1 月 1 日放假"
          ? revoked
          : await noticeResponse(
              await admin.json(writePath(revoked), "PATCH", { content: content(text) }),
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

  it("upgrades 0018 published Notices and both kinds of drafts without replaying notifications", async () => {
    harness = await createApiTestHarness({ migrate: false });
    const { db, pool } = harness;
    await migrateTestDatabaseThrough(db, 18);
    const { superAdminUserId } = await seedSystem({ db, superAdmin: { password: "Admin123!" } });
    const publishedAt = "2026-01-01T11:12:13.456Z";
    const readAt = "2026-01-02T11:12:13.789Z";
    await pool.query(
      `INSERT INTO sys_notices (id, title, content, status, published_at) OVERRIDING SYSTEM VALUE
       VALUES (41, 'Published', $1, 'published', $2),
              (42, 'Draft', $1, 'draft', NULL),
              (43, 'Draft with a legacy receipt', $1, 'draft', NULL)`,
      [content("Existing content"), publishedAt],
    );
    await pool.query(
      "INSERT INTO sys_notice_reads (notice_id, user_id, read_at) VALUES (41, $1, $2), (43, $1, $2)",
      [superAdminUserId, readAt],
    );
    const admin = await harness.signIn("admin", "Admin123!");
    const events = await admin.openSseStream();
    try {
      await events.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await migrateDatabase(db);
      await migrateDatabase(db);
      expect(await (await admin.request("/api/notices/inbox")).json()).toMatchObject({
        items: [{ id: 41, publicationNumber: 1, publishedAt, readAt, isRead: true }],
        total: 1,
        unreadCount: 0,
      });
      expect(await adminNotice(admin, 41)).toMatchObject({
        publishedAt,
        publicationNumber: 1,
        readCount: 1,
      });
      expect(
        await (
          await admin.json("/api/notices/inbox/41/read", "POST", { publicationNumber: 1 })
        ).json(),
      ).toMatchObject({ readAt, unreadCount: 0 });
      for (const id of [42, 43]) {
        expect(await adminNotice(admin, id)).toMatchObject({
          status: "draft",
          publicationNumber: 0,
          readCount: null,
        });
        expect((await admin.request(`/api/notices/inbox/${id}`)).status).toBe(404);
      }

      const draft = await adminNotice(admin, 43);
      const published = await noticeResponse(
        await admin.json(writePath(draft, "/publish"), "POST"),
      );
      expect(published).toMatchObject({ publicationNumber: 1, readCount: 0 });
      expect(await events.nextRealtimeEvent(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED)).toMatchObject({
        payload: { noticeId: 43 },
      });
      expect(
        await (await admin.request("/api/notices/inbox?unreadOnly=true")).json(),
      ).toMatchObject({
        items: [{ id: 43, publicationNumber: 1, isRead: false, readAt: null }],
        total: 1,
        unreadCount: 1,
      });
      expect(
        (await admin.json("/api/notices/inbox/43/read", "POST", { publicationNumber: 1 })).status,
      ).toBe(200);
      expect(await adminNotice(admin, 43)).toMatchObject({ readCount: 1 });
      const receipts = await db
        .select()
        .from(schema.sysNoticeReads)
        .where(eq(schema.sysNoticeReads.noticeId, 43))
        .orderBy(schema.sysNoticeReads.publicationNumber);
      expect(receipts).toMatchObject([
        { publicationNumber: 0, readAt: new Date(readAt) },
        { publicationNumber: 1 },
      ]);
    } finally {
      await events.close();
    }
  });
});
