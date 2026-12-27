// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { toast } from "@tenson/ui/components/toast";
import { cleanup, screen, render as renderView } from "@testing-library/react";
import { act, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RealtimeProvider } from "@/components/layout/realtime-provider";
import { useMarkNoticeRead } from "@/components/notices/notice-inbox-reader";
import messages from "@/i18n/messages/zh-CN";
import { createRealtimeSubscription } from "@/lib/api/realtime";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../support/api-server"));

vi.mock("@tenson/ui/components/toast", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/api/realtime", () => ({
  createRealtimeSubscription: vi.fn(() => ({ close() {} })),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useRouter: () => ({}),
}));

function render(client: QueryClient, children: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return renderView(
    <QueryClientProvider client={client}>
      <IntlProvider locale="zh-CN" messages={messages} timeZone="UTC">
        {children}
      </IntlProvider>
    </QueryClientProvider>,
  );
}

const first = { id: 7, publicationNumber: 1, isRead: false };
const before = { items: [first], unreadCount: 1 };

describe("Notice inbox updates", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  beforeEach(() => bindTestRegionalPreferences());
  afterEach(() => {
    cleanup();
    client.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    [200, { items: [{ ...first, isRead: true }], unreadCount: 0 }],
    [404, { items: [], unreadCount: 0 }],
    [409, { items: [{ ...first, publicationNumber: 2 }], unreadCount: 1 }],
  ] as const)(
    "keeps the newly opened bell in sync after mark-read returns %i",
    async (status, after) => {
      const pending = Promise.withResolvers<typeof before>();
      const refreshing = Promise.withResolvers<void>();
      const completed = Promise.withResolvers<void>();
      const reads: unknown[] = [];
      server.use(
        api.post("/api/notices/inbox/{id}/read", async ({ params, request }) => {
          reads.push([String(params.id), await request.json()]);
          return Response.json(status === 200 ? { read: true } : { message: "已撤回或重新发布" }, {
            status,
          });
        }),
      );

      const observe = (pageSize: number) =>
        new QueryObserver(client, {
          queryKey: ["get", "/api/notices/inbox", { params: { query: { page: 1, pageSize } } }],
          queryFn: async () => {
            if (!reads.length) return pageSize === 10 ? pending.promise : before;
            refreshing.resolve();
            return after;
          },
        });
      function Workbench() {
        const { markRead } = useMarkNoticeRead();
        return (
          <button
            type="button"
            onClick={() => void markRead(first).then(completed.resolve, completed.reject)}
          >
            标记为已读
          </button>
        );
      }

      const { unmount } = render(client, <Workbench />);
      const workbench = observe(6);
      const bell = observe(10);
      const stopWorkbench = workbench.subscribe(() => {});
      const stopBell = bell.subscribe(() => {});
      try {
        expect((await workbench.refetch()).data).toEqual(before);
        expect(bell.getCurrentResult().isPending).toBe(true);
        await act(async () => {
          screen.getByRole("button", { name: "标记为已读" }).click();
          await Promise.race([refreshing.promise, completed.promise]);
          pending.resolve(before);
          await completed.promise;
        });
        expect(reads).toEqual([["7", { publicationNumber: 1 }]]);
        expect(workbench.getCurrentResult().data).toEqual(after);
        expect(bell.getCurrentResult().data).toEqual(after);
      } finally {
        stopWorkbench();
        stopBell();
        unmount();
      }
    },
  );

  it("announces current Notices without replaying withdrawn or superseded titles", async () => {
    const notify = vi.mocked(toast.info);
    const { unmount } = render(client, <RealtimeProvider sessionId="reader" />);
    const { handlers } = vi.mocked(createRealtimeSubscription).mock.calls[0]![0];
    const publish = (noticeId: number, publicationNumber: number, title: string) =>
      handlers.onNoticePublished?.({
        noticeId,
        publicationNumber,
        title,
        noticeType: "notice",
        publishedAt: "2026-12-06T08:00:00.000Z",
      });
    try {
      await act(async () => {
        publish(7, 2, "更正");
        handlers.onNoticeRevoked?.({ noticeId: 7, publicationNumber: 1 });
        publish(7, 1, "更正前");
        handlers.onNoticeRevoked?.({ noticeId: 8, publicationNumber: 1 });
        publish(8, 1, "已撤回");
        publish(8, 2, "另一条");
      });
      expect(notify.mock.calls.map(([message]) => message)).toEqual([
        "新公告发布：更正",
        "新公告发布：另一条",
      ]);
    } finally {
      unmount();
    }
  });
});
