import { migrateDatabase, schema } from "@workspace/db";
import { migrateTestDatabaseThrough } from "@workspace/db/testing";
import {
  PERMISSIONS,
  REALTIME_EVENT_TYPES,
  REDACTED_VALUE,
  type RichTextDoc,
} from "@workspace/shared";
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
import { insertPreSoftDeleteUser, seedPreSoftDeleteSystem } from "../../support/legacy-seed";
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

  it("only restores a legacy actor when a successful state change identifies this publication unambiguously", async () => {
    harness = await createApiTestHarness({ migrate: false });
    const { db, pool } = harness;
    await migrateTestDatabaseThrough(db, 19);
    const { superAdminUserId: creator, rootDepartment } = await seedPreSoftDeleteSystem({
      db,
      pool,
      superAdmin: { password: "Admin123!" },
    });
    const { id: publisher } = await insertPreSoftDeleteUser(pool, {
      username: "legacy_publisher",
      name: "发布人乙",
      email: "legacy@example.test",
      password: "Password123!",
      deptId: rootDepartment.id,
    });
    const publishedAt = "2026-01-01T11:12:13.456Z";
    await pool.query(
      `INSERT INTO sys_notices (id, title, status, publication_number, published_at, created_by) OVERRIDING SYSTEM VALUE
       VALUES (51, 'Published', 'published', 1, $1, $2),
              (52, 'Ambiguous', 'published', 1, $1, $2),
              (53, 'No known time', 'published', 1, NULL, $2),
              (54, 'Withdrawn', 'revoked', 1, $1, $2)`,
      [publishedAt, creator],
    );
    const legacyPublish = (id: number, userId: string, before = "draft", time = publishedAt) => ({
      userId,
      action: "system:notice:publish",
      method: "POST",
      path: "/api/notices/" + id + "/publish",
      durationMs: 1,
      statusCode: 200,
      payload: {
        before: { id, status: before },
        after: { id, status: "published", publishedAt: time },
      },
    });
    const legacyAuditRows = [
      legacyPublish(51, publisher),
      // 旧接口重复发布也曾返回 200，只有真正改变状态的请求能证明发布人。
      legacyPublish(51, creator, "published"),
      legacyPublish(51, creator, "draft", "2025-12-03T11:12:13.456Z"),
      { ...legacyPublish(51, creator), statusCode: 500 },
      legacyPublish(52, creator),
      legacyPublish(52, publisher),
      legacyPublish(54, publisher),
      {
        userId: creator,
        action: "system:notice:revoke",
        method: "POST",
        path: "/api/notices/54/revoke",
        durationMs: 1,
        statusCode: 200,
        payload: {
          before: { id: 54, status: "published", publishedAt },
          after: { id: 54, status: "revoked", publishedAt },
        },
      },
    ];
    for (const row of legacyAuditRows) {
      await pool.query(
        `INSERT INTO sys_audit_logs (user_id, action, method, path, duration_ms, status_code, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [row.userId, row.action, row.method, row.path, row.durationMs, row.statusCode, row.payload],
      );
    }
    await migrateDatabase(db);
    await migrateDatabase(db);
    const admin = await harness.signIn("admin", "Admin123!");
    expect(await adminNotice(admin, 51)).toMatchObject({
      createdBy: creator,
      publishedBy: publisher,
      publishedByName: "发布人乙",
      publishedAt,
    });
    expect(await adminNotice(admin, 52)).toMatchObject({
      publishedBy: null,
      publishedByName: null,
      publishedAt,
    });
    expect(await (await admin.request("/api/notices/inbox/53")).json()).toMatchObject({
      publishedByName: null,
      publishedAt: null,
    });
    expect(await adminNotice(admin, 54)).toMatchObject({
      publishedBy: publisher,
      publishedAt,
      revokedBy: creator,
      revokedAt: null,
    });
  });

  it("upgrades 0018 published Notices and both kinds of drafts without replaying notifications", async () => {
    harness = await createApiTestHarness({ migrate: false });
    const { db, pool } = harness;
    await migrateTestDatabaseThrough(db, 18);
    const { superAdminUserId } = await seedPreSoftDeleteSystem({
      db,
      pool,
      superAdmin: { password: "Admin123!" },
    });
    const publishedAt = "2026-01-01T11:12:13.456Z";
    const readAt = "2026-01-02T11:12:13.789Z";
    await pool.query(
      `INSERT INTO sys_notices (id, title, content, status, published_at, created_by) OVERRIDING SYSTEM VALUE
       VALUES (41, 'Published', $1, 'published', $2, $3),
              (42, 'Draft', $1, 'draft', NULL, $3),
              (43, 'Draft with a legacy receipt', $1, 'draft', NULL, $3)`,
      [content("Existing content"), publishedAt, superAdminUserId],
    );
    await pool.query(
      "INSERT INTO sys_notice_reads (notice_id, user_id, read_at) VALUES (41, $1, $2), (43, $1, $2)",
      [superAdminUserId, readAt],
    );
    // The current Session schema is available only after migration, so observe
    // the public notification channel across the migration itself.
    const notifications: unknown[] = [];
    const subscriber = harness.redis.duplicate();
    subscriber.on("message", (_channel, message: string) =>
      notifications.push(JSON.parse(message)),
    );
    let events: Awaited<ReturnType<TestSession["openSseStream"]>> | undefined;
    try {
      await subscriber.subscribe(harness.eventHub.channels.broadcast);
      await migrateDatabase(db);
      await migrateDatabase(db);
      const admin = await harness.signIn("admin", "Admin123!");
      events = await admin.openSseStream();
      await events.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      expect(await (await admin.request("/api/notices/inbox")).json()).toMatchObject({
        items: [
          {
            id: 41,
            publicationNumber: 1,
            publishedAt,
            publishedByName: null,
            readAt,
            isRead: true,
          },
        ],
        total: 1,
        unreadCount: 0,
      });
      expect(await adminNotice(admin, 41)).toMatchObject({
        createdBy: superAdminUserId,
        publishedBy: null,
        publishedByName: null,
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
        await admin.json(writeNoticeUrl(draft, "publish"), "POST"),
      );
      expect(published).toMatchObject({ publicationNumber: 1, readCount: 0 });
      expect(await events.nextRealtimeEvent(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED)).toMatchObject({
        payload: { noticeId: 43 },
      });
      expect(notifications).toEqual([
        expect.objectContaining({
          type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
          payload: expect.objectContaining({ noticeId: 43 }),
        }),
      ]);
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
      await events?.close();
      await subscriber.quit();
    }
  });
});
