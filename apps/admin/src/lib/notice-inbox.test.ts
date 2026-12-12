import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { $api } from "./api";
import { noticeInboxDetailOptions, syncNoticeInbox } from "./notice-inbox";

vi.mock("./api", async () => {
  const { createApiClient } = await import("@workspace/api-client");
  const client = createApiClient({
    baseUrl: "http://localhost",
    fetch: (...args) => globalThis.fetch(...args),
  });
  return { apiFetchClient: client.fetchClient, $api: client.apiQuery };
});

const first = { id: 7, publicationNumber: 1 };
const second = { id: 7, publicationNumber: 2 };

describe("Notice inbox publication changes", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  afterEach(() => {
    client.clear();
    vi.unstubAllGlobals();
  });

  it("does not open newly published content through a stale row or retain a withdrawn body", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ ...second, title: "1 月 2 日放假" }));
    expect(await client.query(noticeInboxDetailOptions(first))).toBeNull();
    expect(await client.query(noticeInboxDetailOptions(second))).toMatchObject({
      title: "1 月 2 日放假",
    });
    vi.stubGlobal("fetch", async () => Response.json({ code: "NOT_FOUND" }, { status: 404 }));
    expect(await client.query(noticeInboxDetailOptions(second))).toBeNull();
  });

  it("expires a previous publication immediately and isolates late and unrelated withdrawals", async () => {
    const previous = new QueryObserver(client, noticeInboxDetailOptions(first));
    const current = new QueryObserver(client, noticeInboxDetailOptions(second));
    vi.stubGlobal("fetch", async () => Response.json({ ...first, title: "1 月 1 日放假" }));
    expect((await previous.refetch()).data?.title).toBe("1 月 1 日放假");
    const stopPrevious = previous.subscribe(() => {});
    vi.stubGlobal("fetch", async () => Response.json({ ...second, title: "1 月 2 日放假" }));
    expect((await current.refetch()).data?.title).toBe("1 月 2 日放假");
    const stopCurrent = current.subscribe(() => {});
    try {
      await syncNoticeInbox(client, "notice.published", { noticeId: 7, publicationNumber: 2 });
      expect(previous.getCurrentResult().data).toBeNull();
      await syncNoticeInbox(client, "notice.revoked", { noticeId: 7, publicationNumber: 1 });
      await syncNoticeInbox(client, "notice.revoked", { noticeId: 8, publicationNumber: 2 });
      expect(current.getCurrentResult().data?.title).toBe("1 月 2 日放假");
      await syncNoticeInbox(client, "notice.revoked", { noticeId: 7, publicationNumber: 2 });
      expect(current.getCurrentResult().data).toBeNull();
    } finally {
      stopPrevious();
      stopCurrent();
    }
  });

  it("refreshes an unread page still loading when its final Notice is withdrawn", async () => {
    const before = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", async () => {
      started.resolve();
      return before.promise;
    });
    const inbox = new QueryObserver(
      client,
      $api.queryOptions("get", "/api/notices/inbox", {
        params: { query: { page: 2, pageSize: 6, unreadOnly: "true" } },
      }),
    );
    const stop = inbox.subscribe(() => {});
    try {
      await started.promise;
      vi.stubGlobal("fetch", async () => Response.json({ items: [], total: 6, unreadCount: 6 }));
      const refresh = syncNoticeInbox(client, "notice.revoked", {
        noticeId: 7,
        publicationNumber: 1,
      });
      before.resolve(Response.json({ items: [first], total: 7, unreadCount: 7 }));
      await refresh;
      expect(inbox.getCurrentResult().data).toMatchObject({ items: [], total: 6, unreadCount: 6 });
    } finally {
      stop();
    }
  });
});
