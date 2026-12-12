// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@workspace/api-client";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NoticeReadersDialog } from "@/components/system/notice-readers-dialog";
import zh from "@/i18n/messages/zh-CN";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const fetchReaders = vi.hoisted(() => vi.fn<(request: Request) => Promise<Response>>());
vi.mock("@/lib/api", async () => {
  const { createApiClient } = await import("@workspace/api-client");
  return {
    $api: createApiClient({ baseUrl: "https://api.example.test", fetch: fetchReaders }).apiQuery,
  };
});

const notice = { id: 12, title: "放假安排", publicationNumber: 2 };
type ReaderPage = ApiComponents["schemas"]["ListNoticeReadersResponse"];

describe("Notice reader details", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let client: QueryClient;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient();
    return bindTestRegionalPreferences();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  });

  async function openDialog(response: (url: URL) => ReaderPage) {
    fetchReaders.mockImplementation(async (request) =>
      Response.json(response(new URL(request.url))),
    );
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <UiLocaleProvider locale="zh-CN">
            <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Tokyo">
              <NoticeReadersDialog notice={notice} onClose={() => {}} />
            </IntlProvider>
          </UiLocaleProvider>
        </QueryClientProvider>,
      );
    });
  }

  async function waitForDialog(text: string) {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(text);
    });
  }

  it.each([
    [0, "本次发布暂无人员已读"],
    [3, "您的可见范围内暂无已读人员"],
  ] as const)(
    "distinguishes zero visible readers when %i Users confirmed",
    async (readCount, empty) => {
      await openDialog(() => ({
        publicationNumber: 2,
        readCount,
        total: 0,
        scopeLimited: true,
        page: 1,
        pageSize: 10,
        items: [],
      }));
      await waitForDialog(empty);
      expect(document.body.textContent).toContain("放假安排");
      expect(document.body.textContent).toContain(`本次发布共 ${readCount} 人已读`);
      expect(document.body.textContent).toContain("仅显示您可见的已读人员，共 0 人");
    },
  );

  it("paginates the same publication, shows visible and overall counts, and uses the viewer's Time Zone", async () => {
    const requests: URL[] = [];
    const readers = Array.from({ length: 11 }, (_, index) => ({
      userId: String(index),
      username: `reader-${index}`,
      name: `读者 ${index}`,
      readAt: "2026-01-02T20:12:13.000Z",
    }));
    await openDialog((url) => {
      requests.push(url);
      const page = Number(url.searchParams.get("page"));
      const pageSize = Number(url.searchParams.get("pageSize"));
      return {
        publicationNumber: 2,
        readCount: 15,
        total: readers.length,
        scopeLimited: true,
        page,
        pageSize,
        items: readers.slice((page - 1) * pageSize, page * pageSize),
      };
    });
    await waitForDialog("reader-0");
    expect(document.body.textContent).toContain("本次发布共 15 人已读");
    expect(document.body.textContent).toContain("仅显示您可见的已读人员，共 11 人");
    expect(document.body.textContent).toContain("01-03 上午 5:12:13");
    expect(document.body.textContent).not.toContain("reader-10");
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!.click(),
    );
    await waitForDialog("reader-10");
    expect(document.body.textContent).not.toContain("reader-0");
    expect(
      requests.map((url) => [
        url.pathname,
        url.searchParams.get("publicationNumber"),
        url.searchParams.get("page"),
      ]),
    ).toEqual([
      ["/api/notices/12/readers", "2", "1"],
      ["/api/notices/12/readers", "2", "2"],
    ]);

    fetchReaders.mockResolvedValueOnce(
      Response.json({ code: "CONFLICT", message: "此公告已重新发布。" }, { status: 409 }),
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="上一页"]')!.click(),
    );
    await waitForDialog("此公告已重新发布。");
    expect(document.body.textContent).not.toContain("reader-");
  });
});
