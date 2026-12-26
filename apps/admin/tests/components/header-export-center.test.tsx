import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EXPORT_JOB_STATUSES } from "@tenson/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";

import {
  formatExportExpiryCountdown,
  getExportStatusBadge,
  HeaderExportCenter,
  isExportJobDownloadable,
} from "@/components/layout/header-export-center";
import en from "@/i18n/messages/en-US";
import ja from "@/i18n/messages/ja-JP";
import zh from "@/i18n/messages/zh-CN";

const t = createTranslator({ locale: "zh-CN", messages: zh, namespace: "exports" });

describe("HeaderExportCenter", () => {
  it.each([
    ["zh-CN", zh, "我的导出记录"],
    ["en-US", en, "My exports"],
    ["ja-JP", ja, "自分のエクスポート履歴"],
  ] as const)("renders a localized header trigger in SSR for %s", (locale, messages, label) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale={locale} messages={messages} timeZone="Asia/Shanghai">
          <HeaderExportCenter open={false} onOpenChange={() => undefined} />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain(`aria-label="${label}"`);
  });

  it("formats expiry countdown accurately across days, hours, minutes, and expired timestamps", () => {
    const base = Date.parse("2026-06-01T00:00:00.000Z");
    expect(formatExportExpiryCountdown(null, t, base)).toBe("-");
    expect(formatExportExpiryCountdown("2026-05-31T23:59:59.000Z", t, base)).toBe("已过期");
    expect(formatExportExpiryCountdown("2026-06-01T00:00:30.000Z", t, base)).toBe("即将过期");
    expect(formatExportExpiryCountdown("2026-06-01T00:15:00.000Z", t, base)).toBe("剩余 15 分钟");
    expect(formatExportExpiryCountdown("2026-06-01T03:20:00.000Z", t, base)).toBe(
      "剩余 3 小时 20 分钟",
    );
    expect(formatExportExpiryCountdown("2026-06-03T05:00:00.000Z", t, base)).toBe(
      "剩余 2 天 5 小时",
    );
    const tEn = createTranslator({ locale: "en-US", messages: en, namespace: "exports" });
    const tJa = createTranslator({ locale: "ja-JP", messages: ja, namespace: "exports" });
    expect(formatExportExpiryCountdown("2026-06-01T01:15:00.000Z", tEn, base)).toBe(
      "1 hour 15 minutes left",
    );
    expect(formatExportExpiryCountdown("2026-06-03T05:00:00.000Z", tJa, base)).toBe(
      "残り 2 日 5 時間",
    );
  });

  it("maps Export Job statuses to semantic DictBadge variants and downloadability", () => {
    const base = Date.parse("2026-06-01T00:00:00.000Z");
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.PENDING, t)).toEqual({
      label: "排队中",
      variant: "warning",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.PROCESSING, t)).toEqual({
      label: "生成中",
      variant: "info",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.COMPLETED, t)).toEqual({
      label: "已完成",
      variant: "success",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.FAILED, t)).toEqual({
      label: "已失败",
      variant: "destructive",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.EXPIRED, t)).toEqual({
      label: "已过期",
      variant: "secondary",
    });

    expect(
      isExportJobDownloadable(
        {
          status: EXPORT_JOB_STATUSES.COMPLETED,
          fileId: 10,
          expiresAt: "2026-06-08T00:00:00.000Z",
        },
        base,
      ),
    ).toBe(true);
    expect(
      isExportJobDownloadable(
        {
          status: EXPORT_JOB_STATUSES.COMPLETED,
          fileId: 10,
          expiresAt: "2026-05-31T00:00:00.000Z",
        },
        base,
      ),
    ).toBe(false);
    expect(
      isExportJobDownloadable(
        {
          status: EXPORT_JOB_STATUSES.PROCESSING,
          fileId: null,
          expiresAt: null,
        },
        base,
      ),
    ).toBe(false);
  });
});
