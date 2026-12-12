import {
  EMPTY_RICH_TEXT_DOC,
  ERROR_CODES,
  errorResponseSchema,
  PERMISSIONS,
  REALTIME_EVENT_TYPES,
  type RichTextDoc,
} from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { noticeItemSchema, type NoticeItemDto } from "../../../src/modules/notices/schema";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";
import { writeNoticeUrl } from "../../support/notices";

async function savedNotice(response: Response) {
  expect(response.status).toBe(200);
  return noticeItemSchema.parse(await response.json());
}

describe("Spec 04-04 — Notice lifecycle, Tiptap JSON AST allowlist, inbox isolation, idempotent reads & guards (Testcontainers PG 17 + Redis 7)", () => {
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

  it("enforces strict Tiptap JSON AST allowlist, isolates drafts from inbox, supports publish/revoke, and records idempotent read receipts", async () => {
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

    // 1. Disallowed AST nodes and unsafe link protocols are rejected with 400
    const badNodeRes = await admin.json("/api/notices", "POST", {
      title: "恶意节点公告",
      noticeType: "announcement",
      content: {
        type: "doc",
        content: [{ type: "script", content: [{ type: "text", text: "alert(1)" }] }],
      },
    });
    expect(badNodeRes.status).toBe(400);

    const badLinkRes = await admin.json("/api/notices", "POST", {
      title: "恶意链接公告",
      noticeType: "announcement",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "危险链接",
                marks: [{ type: "link", attrs: { href: "javascript:alert(3)" } }],
              },
            ],
          },
        ],
      },
    });
    expect(badLinkRes.status).toBe(400);

    // 2. Create a valid Tiptap JSON draft Notice with injected extra attrs -> stripped & normalized cleanly
    const createRes = await admin.json("/api/notices", "POST", {
      title: "数据库停机维护公告",
      noticeType: "announcement",
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 2, onclick: "alert(1)" },
            content: [{ type: "text", text: "维护计划 & R&D <v2>" }],
          },
          {
            type: "paragraph",
            attrs: { style: "position:fixed" },
            content: [
              { type: "text", text: "今晚 " },
              { type: "text", text: "23:00", marks: [{ type: "bold" }] },
              { type: "text", text: " 维护，查看 " },
              {
                type: "text",
                text: "状态页",
                marks: [
                  {
                    type: "link",
                    attrs: {
                      href: "https://status.example.com",
                      target: "_blank",
                      rel: "opener",
                      onclick: "alert(2)",
                    },
                  },
                ],
              },
            ],
          },
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    attrs: { colspan: 99, colwidth: [120] },
                    content: [{ type: "paragraph", content: [{ type: "text", text: "项目" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(createRes.status).toBe(201);
    const created = noticeItemSchema.parse(await createRes.json());
    expect(created.status).toBe("draft");
    expect(created.publishedAt).toBeNull();
    expect(created.content).toEqual({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "维护计划 & R&D <v2>" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "今晚 " },
            { type: "text", text: "23:00", marks: [{ type: "bold" }] },
            { type: "text", text: " 维护，查看 " },
            {
              type: "text",
              text: "状态页",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://status.example.com/",
                    rel: "noopener noreferrer",
                    target: "_blank",
                  },
                },
              ],
            },
          ],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 20 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "项目" }] }],
                },
              ],
            },
          ],
        },
      ],
    });

    // 3. Draft is invisible to User inbox list, detail, and mark-read (returns 404)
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
      (await reader.json(`/api/notices/inbox/${created.id}/read`, "POST", { publicationNumber: 1 }))
        .status,
    ).toBe(404);

    // 4. Publish Notice -> immediately visible in reader inbox with clean unescaped excerpt
    const published = await savedNotice(
      await admin.request(writeNoticeUrl(created, "publish"), { method: "POST" }),
    );
    expect(published.status).toBe("published");
    expect(published.publishedAt).toBeTruthy();

    const inboxAfterPublish = await reader.request("/api/notices/inbox?unreadOnly=true");
    expect(inboxAfterPublish.status).toBe(200);
    const inboxBody1 = (await inboxAfterPublish.json()) as {
      items: Array<{ id: number; publicationNumber: number; isRead: boolean; excerpt: string }>;
      unreadCount: number;
    };
    expect(inboxBody1.unreadCount).toBe(1);
    expect(inboxBody1.items).toEqual([
      expect.objectContaining({
        id: created.id,
        publicationNumber: 1,
        isRead: false,
        excerpt: "维护计划 & R&D <v2> 今晚 23:00 维护，查看 状态页 项目",
      }),
    ]);

    const detailRes = await reader.request(`/api/notices/inbox/${created.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      content: RichTextDoc;
      publicationNumber: number;
      isRead: boolean;
    };
    expect(detail.isRead).toBe(false);
    expect(detail.content.type).toBe("doc");

    // 5. Mark as read twice -> idempotent (same readAt), unreadCount drops to 0, admin readCount becomes 1
    const readRes1 = await reader.json(`/api/notices/inbox/${created.id}/read`, "POST", {
      publicationNumber: inboxBody1.items[0]!.publicationNumber,
    });
    expect(readRes1.status).toBe(200);
    const readBody1 = (await readRes1.json()) as {
      read: boolean;
      readAt: string;
      unreadCount: number;
    };
    expect(readBody1.read).toBe(true);
    expect(readBody1.unreadCount).toBe(0);

    const readRes2 = await reader.json(`/api/notices/inbox/${created.id}/read`, "POST", {
      publicationNumber: detail.publicationNumber,
    });
    expect(readRes2.status).toBe(200);
    const readBody2 = (await readRes2.json()) as { readAt: string; unreadCount: number };
    expect(readBody2.unreadCount).toBe(0);
    expect(readBody2.readAt).toBe(readBody1.readAt);

    const adminDetail = await admin.request(`/api/notices/${created.id}`);
    expect(adminDetail.status).toBe(200);
    expect(((await adminDetail.json()) as { readCount: number }).readCount).toBe(1);

    const corrected = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "更新说明" }] }],
    };
    for (const body of [{ title: "已修改" }, { noticeType: "notice" }, { content: corrected }]) {
      expect((await admin.json(writeNoticeUrl(published), "PATCH", body)).status).toBe(409);
    }
    expect((await admin.request(writeNoticeUrl(published), { method: "DELETE" })).status).toBe(409);
    expect(
      (await admin.request(writeNoticeUrl(published, "publish"), { method: "POST" })).status,
    ).toBe(409);
    const unchanged = await savedNotice(await admin.request("/api/notices/" + created.id));
    expect(unchanged).toEqual({ ...published, readCount: 1 });
    expect(await (await reader.request("/api/notices/inbox/" + created.id)).json()).toMatchObject({
      content: created.content,
      readAt: readBody1.readAt,
    });

    const revoked = await savedNotice(
      await admin.request(writeNoticeUrl(published, "revoke"), { method: "POST" }),
    );
    expect(revoked).toMatchObject({
      status: "revoked",
      publishedAt: published.publishedAt,
      publicationNumber: 1,
      readCount: null,
    });
    const inboxPath = "/api/notices/inbox/" + created.id;
    expect((await reader.request(inboxPath)).status).toBe(404);
    expect(
      (
        await reader.json(inboxPath + "/read", "POST", {
          publicationNumber: detail.publicationNumber,
        })
      ).status,
    ).toBe(404);
    expect(await (await reader.request("/api/notices/inbox")).json()).toMatchObject({
      items: [],
      unreadCount: 0,
    });

    const emptied = await savedNotice(
      await admin.json(writeNoticeUrl(revoked), "PATCH", { content: EMPTY_RICH_TEXT_DOC }),
    );
    expect(
      (await admin.request(writeNoticeUrl(emptied, "publish"), { method: "POST" })).status,
    ).toBe(400);
    const patched = await savedNotice(
      await admin.json(writeNoticeUrl(emptied), "PATCH", { content: corrected }),
    );
    expect(patched).toMatchObject({
      status: "revoked",
      content: corrected,
      publishedAt: published.publishedAt,
    });
    for (const status of ["draft", "published", "revoked"]) {
      const result = await admin.request(
        "/api/notices?keyword=" + encodeURIComponent(created.title) + "&status=" + status,
      );
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({ items: status === "revoked" ? [patched] : [] });
    }
    expect((await reader.request(inboxPath)).status).toBe(404);
    const republished = await savedNotice(
      await admin.request(writeNoticeUrl(patched, "publish"), { method: "POST" }),
    );
    expect(republished).toMatchObject({
      id: created.id,
      status: "published",
      content: corrected,
      publicationNumber: 2,
      readCount: 0,
    });
    expect(await (await reader.request(inboxPath)).json()).toMatchObject({ content: corrected });
    const finalRevocation = await savedNotice(
      await admin.request(writeNoticeUrl(republished, "revoke"), { method: "POST" }),
    );
    expect(
      (await admin.request(writeNoticeUrl(finalRevocation), { method: "DELETE" })).status,
    ).toBe(200);
    expect((await admin.request("/api/notices/" + created.id)).status).toBe(404);
  });

  it("rejects publishing an empty draft and revoking an unpublished Notice", async () => {
    const emptyDraftRes = await admin.json("/api/notices", "POST", {
      title: "空正文草稿",
      noticeType: "notice",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "   " }] }],
      },
    });
    expect(emptyDraftRes.status).toBe(201);
    const emptyDraft = noticeItemSchema.parse(await emptyDraftRes.json());
    expect(
      (await admin.request(writeNoticeUrl(emptyDraft, "publish"), { method: "POST" })).status,
    ).toBe(400);
    expect(
      (await admin.request(writeNoticeUrl(emptyDraft, "revoke"), { method: "POST" })).status,
    ).toBe(409);
    expect((await admin.request(writeNoticeUrl(emptyDraft), { method: "DELETE" })).status).toBe(
      200,
    );
  });

  it("rejects stale edits, deletion, publication and revocation even after returning to the same status", async () => {
    const response = await admin.json("/api/notices", "POST", {
      title: "原始通知",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "1 月 1 日" }] }],
      },
    });
    expect(response.status).toBe(201);
    const draft = noticeItemSchema.parse(await response.json());
    const edited = await savedNotice(
      await admin.json(writeNoticeUrl(draft), "PATCH", { title: "更正通知" }),
    );
    expect(edited.status).toBe("draft");
    expect((await admin.json(writeNoticeUrl(draft), "PATCH", { title: "过期编辑" })).status).toBe(
      409,
    );
    expect((await admin.request(writeNoticeUrl(draft), { method: "DELETE" })).status).toBe(409);
    expect((await admin.request(writeNoticeUrl(draft, "publish"), { method: "POST" })).status).toBe(
      409,
    );
    const path = "/api/notices/" + draft.id;
    expect((await admin.request(path + "/publish", { method: "POST" })).status).toBe(400);
    expect(await savedNotice(await admin.request(path))).toEqual(edited);

    const stream = await admin.openSseStream();
    try {
      await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      const race = async (target: NoticeItemDto, action: "publish" | "revoke") => {
        const submit = () => admin.request(writeNoticeUrl(target, action), { method: "POST" });
        const responses = await Promise.all([submit(), submit()]);
        expect(responses.map((item) => item.status).sort((a, b) => a - b)).toEqual([200, 409]);
        return savedNotice(responses.find((item) => item.ok)!);
      };
      const published = await race(edited, "publish");
      const revoked = await race(published, "revoke");
      expect(
        (await admin.request(writeNoticeUrl(revoked, "revoke"), { method: "POST" })).status,
      ).toBe(409);
      expect((await admin.json(writeNoticeUrl(edited), "PATCH", { title: "旧草稿" })).status).toBe(
        409,
      );
      const republished = await savedNotice(
        await admin.request(writeNoticeUrl(revoked, "publish"), { method: "POST" }),
      );
      expect(
        (await admin.request(writeNoticeUrl(published, "revoke"), { method: "POST" })).status,
      ).toBe(409);
      expect(await savedNotice(await admin.request(path))).toEqual(republished);

      // 用下一次成功发布作为边界，重复广播会改变读者实际收到的事件顺序。
      for (const expected of [
        REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
        REALTIME_EVENT_TYPES.NOTICE_REVOKED,
        REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
      ]) {
        let frame = await stream.nextChunk();
        while (frame.comment) frame = await stream.nextChunk();
        expect(frame.event).toBe(expected);
      }
      const last = await savedNotice(
        await admin.request(writeNoticeUrl(republished, "revoke"), { method: "POST" }),
      );
      expect((await admin.request(writeNoticeUrl(last), { method: "DELETE" })).status).toBe(200);
    } finally {
      await stream.close();
    }
  });

  it("enforces system:notice:* permissions including separate publish guard, while keeping inbox accessible to authenticated Users", async () => {
    // Unauthenticated callers receive 401
    expect((await harness.app.request("/api/notices/inbox")).status).toBe(401);
    expect((await harness.app.request("/api/notices")).status).toBe(401);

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
          content: EMPTY_RICH_TEXT_DOC,
        })
      ).status,
    ).toBe(403);
    expect((await guest.json("/api/notices/1", "PATCH", { title: "越权改名" })).status).toBe(403);
    expect((await guest.request("/api/notices/1/publish", { method: "POST" })).status).toBe(403);
    expect((await guest.request("/api/notices/1/revoke", { method: "POST" })).status).toBe(403);
    expect((await guest.request("/api/notices/1", { method: "DELETE" })).status).toBe(403);

    // Role with list/create/update but WITHOUT system:notice:publish can draft but cannot publish/revoke
    const authorRoleRes = await admin.json("/api/roles", "POST", {
      code: "notice_drafter",
      name: "公告起草员",
      dataScope: "SELF",
      permissionCodes: [
        PERMISSIONS.SYSTEM_NOTICE_LIST,
        PERMISSIONS.SYSTEM_NOTICE_CREATE,
        PERMISSIONS.SYSTEM_NOTICE_UPDATE,
      ],
    });
    expect(authorRoleRes.status).toBe(201);
    const authorRole = (await authorRoleRes.json()) as { id: number };

    const createDrafterRes = await admin.json("/api/users", "POST", {
      username: "notice_drafter_user",
      name: "公告起草用户",
      email: "notice_drafter@example.com",
      password: "Password123!",
      deptId: rootDeptId,
      roleIds: [authorRole.id],
    });
    expect(createDrafterRes.status).toBe(201);
    const drafter = await harness.signIn("notice_drafter_user", "Password123!");

    const draftRes = await drafter.json("/api/notices", "POST", {
      title: "起草员草稿",
      noticeType: "notice",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "待审核发布" }] }],
      },
    });
    expect(draftRes.status).toBe(201);
    const draft = noticeItemSchema.parse(await draftRes.json());

    expect(
      (await drafter.request(writeNoticeUrl(draft, "publish"), { method: "POST" })).status,
    ).toBe(403);
    const published = await savedNotice(
      await admin.request(writeNoticeUrl(draft, "publish"), { method: "POST" }),
    );
    expect(
      (await drafter.request(writeNoticeUrl(published, "revoke"), { method: "POST" })).status,
    ).toBe(403);
    const revoked = await savedNotice(
      await admin.request(writeNoticeUrl(published, "revoke"), { method: "POST" }),
    );
    const edited = await savedNotice(
      await drafter.json(writeNoticeUrl(revoked), "PATCH", { title: "起草员更正" }),
    );
    expect(edited.status).toBe("revoked");
    expect(
      (await drafter.request(writeNoticeUrl(edited, "publish"), { method: "POST" })).status,
    ).toBe(403);
    expect((await drafter.request(writeNoticeUrl(edited), { method: "DELETE" })).status).toBe(403);
    expect((await admin.request(writeNoticeUrl(edited), { method: "DELETE" })).status).toBe(200);
  });

  it("keeps unpublished Notices last in both publication orders and uses the inbox page size separately", async () => {
    async function createDraft(title: string) {
      const response = await admin.json("/api/notices", "POST", {
        title,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: title }] }],
        },
      });
      expect(response.status).toBe(201);
      return noticeItemSchema.parse(await response.json());
    }

    const first = await createDraft("Publication order A");
    const draft = await createDraft("Publication order B");
    await savedNotice(await admin.request(writeNoticeUrl(first, "publish"), { method: "POST" }));

    const query = new URLSearchParams({ keyword: "Publication order", sortBy: "publishedAt" });
    for (const order of ["asc", "desc"]) {
      query.set("sortOrder", order);
      const response = await admin.request(`/api/notices?${query.toString()}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        items: [{ id: first.id }, { id: draft.id, publishedAt: null }],
        page: 1,
        pageSize: 20,
        total: 2,
      });
    }

    const inbox = await admin.request("/api/notices/inbox?keyword=Publication+order");
    expect(await inbox.json()).toMatchObject({ items: [{ id: first.id }], page: 1, pageSize: 10 });
    expect((await admin.request("/api/notices?pageSize=101")).status).toBe(400);
  });
});
