import type { ApiComponents } from "@tenson/api-client";
import type { Locale } from "@tenson/shared/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import {
  NoticeAttribution,
  NoticeInboxAttribution,
} from "@/components/notices/notice-preview-dialog";
import { loadAdminMessages } from "@/i18n/messages";

const publication = {
  id: 1,
  title: "放假通知",
  content: { type: "doc" },
  noticeType: "notice",
  publicationNumber: 1,
  publishedByName: "乙",
  publishedByArchived: false,
  publishedAt: "2026-01-01T00:30:01.000Z",
} as const;
const withdrawn: ApiComponents["schemas"]["NoticeItem"] = {
  ...publication,
  status: "revoked",
  createdBy: "creator",
  createdByName: "甲",
  createdByArchived: false,
  createdAt: "2026-01-01T00:10:00.000Z",
  publishedBy: "publisher",
  revokedBy: "revoker",
  revokedByName: "丙",
  revokedByArchived: false,
  revokedAt: "2026-01-01T00:40:02.000Z",
  updatedAt: "2026-01-02T00:40:02.000Z",
  readCount: null,
};
const inbox = { ...publication, isRead: false, readAt: null };

async function render(
  notice: ApiComponents["schemas"]["NoticeItem"] | ApiComponents["schemas"]["NoticeInboxDetail"],
  locale: Locale = "zh-CN",
  timeZone = "Asia/Shanghai",
) {
  return renderToStaticMarkup(
    <IntlProvider locale={locale} messages={await loadAdminMessages(locale)} timeZone={timeZone}>
      <NoticeAttribution notice={notice} />
    </IntlProvider>,
  );
}

describe("Notice attribution", () => {
  it("displays the publisher and local time in inbox summaries, including incomplete history", async () => {
    const html = renderToStaticMarkup(
      <IntlProvider
        locale="zh-CN"
        messages={await loadAdminMessages("zh-CN")}
        timeZone="America/New_York"
      >
        <p>
          <NoticeInboxAttribution notice={inbox} />
        </p>
        <p>
          <NoticeInboxAttribution
            notice={{ publishedByName: null, publishedByArchived: false, publishedAt: null }}
          />
        </p>
      </IntlProvider>,
    );
    expect(html).toContain("乙 · ");
    expect(html).toContain("下午 7:30:01");
    expect(html).toContain("无记录 · 无记录");
  });

  it("shows all three Users on withdrawn Notices with the viewer's Time Zone and only the publisher to readers", async () => {
    const administration = await render(withdrawn);
    expect(administration).toContain("创建人：甲");
    expect(administration).toContain("发布人：乙");
    expect(administration).toContain("撤回人：丙");
    expect(administration).toContain("上午 8:30:01");
    expect(administration).toContain("上午 8:40:02");
    const reader = await render(inbox, "zh-CN", "America/New_York");
    expect(reader).toContain("发布人：乙");
    expect(reader).toContain("下午 7:30:01");
    expect(reader).not.toContain("创建人");
    expect(reader).not.toContain("撤回人");
  });

  it("keeps missing history distinct from the creator, last edit time and unpublished drafts", async () => {
    const unknown = await render({
      ...withdrawn,
      publishedBy: null,
      publishedByName: null,
      revokedAt: null,
    });
    expect(unknown).toContain("发布人：无记录");
    expect(unknown).toContain("撤回时间：无记录");
    const draft = await render({
      ...withdrawn,
      status: "draft",
      publicationNumber: 0,
      publishedBy: null,
      publishedByName: null,
      publishedAt: null,
      revokedBy: null,
      revokedByName: null,
      revokedAt: null,
    });
    expect(draft).toContain("创建人：甲");
    expect(draft).not.toContain("发布人");
    expect(draft).not.toContain("撤回人");
  });

  it.each([
    ["zh-CN", "发布人：无记录", "发布时间：无记录"],
    ["en-US", "Published by: No record", "Published at: No record"],
    ["ja-JP", "公開者：記録なし", "公開日時：記録なし"],
  ] as const)("identifies unavailable publication details in %s", async (locale, name, time) => {
    const reader = await render({ ...inbox, publishedByName: null, publishedAt: null }, locale);
    expect(reader).toContain(name);
    expect(reader).toContain(time);
  });
});
