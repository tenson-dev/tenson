import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EXPORT_JOB_STATUSES } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import {
  formatExportExpiryCountdown,
  getExportStatusBadge,
  HeaderExportCenter,
  isExportJobDownloadable,
} from "./header-export-center";

describe("HeaderExportCenter", () => {
  it("renders the header trigger button cleanly in SSR", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale="zh-CN" timeZone="UTC">
          <HeaderExportCenter />
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain('aria-label="我的导出记录"');
  });

  it("formats expiry countdown accurately across days, hours, minutes, and expired timestamps", () => {
    const base = Date.parse("2026-06-01T00:00:00.000Z");
    expect(formatExportExpiryCountdown(null, base)).toBe("-");
    expect(formatExportExpiryCountdown("2026-05-31T23:59:59.000Z", base)).toBe("已过期");
    expect(formatExportExpiryCountdown("2026-06-01T00:00:30.000Z", base)).toBe("即将过期");
    expect(formatExportExpiryCountdown("2026-06-01T00:15:00.000Z", base)).toBe("剩余 15 分钟");
    expect(formatExportExpiryCountdown("2026-06-01T03:20:00.000Z", base)).toBe(
      "剩余 3 小时 20 分钟",
    );
    expect(formatExportExpiryCountdown("2026-06-03T05:00:00.000Z", base)).toBe("剩余 2 天 5 小时");
  });

  it("maps Export Job statuses to semantic DictBadge variants and downloadability", () => {
    const base = Date.parse("2026-06-01T00:00:00.000Z");
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.PENDING)).toEqual({
      label: "排队中",
      variant: "warning",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.PROCESSING)).toEqual({
      label: "生成中",
      variant: "info",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.COMPLETED)).toEqual({
      label: "已完成",
      variant: "success",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.FAILED)).toEqual({
      label: "已失败",
      variant: "destructive",
    });
    expect(getExportStatusBadge(EXPORT_JOB_STATUSES.EXPIRED)).toEqual({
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
