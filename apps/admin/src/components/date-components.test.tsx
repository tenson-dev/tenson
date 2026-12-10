import { Calendar } from "@workspace/ui/components/calendar";
import { DateInput } from "@workspace/ui/components/date-input";
import { DatePicker } from "@workspace/ui/components/date-picker";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import messages from "../i18n/messages/zh-CN";
import { LogDateRangeFilter } from "./logs/log-date-range-filter";

describe("@workspace/ui Calendar, DateInput & DatePicker SSR and markup", () => {
  it("formats visible calendar dates for Chinese and Japanese under SSR", () => {
    const html = renderToStaticMarkup(
      <Calendar captionLayout="dropdown" defaultMonth="2026-12" defaultValue="2026-12-06" />,
    );

    expect(html).toContain('aria-label="上个月"');
    expect(html).toContain('aria-label="下个月"');
    expect(html).toContain('aria-label="月份"');
    expect(html).toContain('aria-label="年份"');
    expect(html).toMatch(/<td[^>]*data-value="2026-12-06"[^>]*><span[^>]*>6<\/span>/);
    expect(html).toContain('aria-label="2026年12月6日星期日"');

    const japaneseHtml = renderToStaticMarkup(<Calendar defaultMonth="2026-12" locale="ja-JP" />);
    expect(japaneseHtml).toMatch(/<td[^>]*data-value="2026-12-06"[^>]*><span[^>]*>6日<\/span>/);
  });

  it("renders DateInput segments for both date and datetime granularities with hidden ISO form value", () => {
    const dateHtml = renderToStaticMarkup(
      <DateInput aria-label="生效日期" defaultValue="2026-12-06" name="effectiveDate" />,
    );

    expect(dateHtml).toContain('data-slot="date-input"');
    expect(dateHtml).toContain('data-slot="date-input-segment"');
    expect(dateHtml).toContain('data-type="year"');
    expect(dateHtml).toContain('data-type="month"');
    expect(dateHtml).toContain('data-type="day"');
    expect(dateHtml).toContain('name="effectiveDate"');
    expect(dateHtml).toContain('value="2026-12-06"');

    const dateTimeHtml = renderToStaticMarkup(
      <DateInput
        aria-label="定时发布时间"
        defaultValue="2026-12-06T14:30"
        granularity="minute"
        name="publishAt"
      />,
    );

    expect(dateTimeHtml).toContain('data-type="hour"');
    expect(dateTimeHtml).toContain('data-type="minute"');
    expect(dateTimeHtml).toContain('value="2026-12-06T14:30"');
  });

  it("renders single-mode and range-mode DatePicker with Chinese labels, clear button, and presets", () => {
    const singleHtml = renderToStaticMarkup(
      <DatePicker clearable defaultValue="2026-12-06" name="dueDate" showHint />,
    );

    expect(singleHtml).toContain('data-slot="date-picker"');
    expect(singleHtml).toContain('data-mode="single"');
    expect(singleHtml).toContain('data-slot="date-picker-input"');
    expect(singleHtml).toContain('data-slot="date-picker-clear"');
    expect(singleHtml).toContain('data-slot="date-picker-trigger"');
    expect(singleHtml).toContain('data-slot="date-picker-hint"');
    expect(singleHtml).toContain('aria-label="选择日期"');
    expect(singleHtml).toContain('aria-label="清除日期"');
    expect(singleHtml).toContain('value="2026-12-06"');

    const rangeHtml = renderToStaticMarkup(
      <DatePicker
        clearable
        defaultOpen
        defaultValue={["2026-12-01", "2026-12-06"]}
        endName="endDate"
        mode="range"
        presets={[{ label: "近 7 天", value: ["2026-11-30", "2026-12-06"] }]}
        startName="startDate"
      />,
    );

    expect(rangeHtml).toContain('data-mode="range"');
    expect(rangeHtml).toContain('aria-label="开始日期"');
    expect(rangeHtml).toContain('aria-label="结束日期"');
    expect(rangeHtml).toContain('data-slot="date-picker-separator"');
    expect(rangeHtml).toContain('name="startDate"');
    expect(rangeHtml).toContain('name="endDate"');
    expect(rangeHtml).toContain('data-slot="date-picker-presets"');
    expect(rangeHtml).toContain("近 7 天");
    expect(rangeHtml).toMatch(/<td[^>]*data-value="2026-12-06"[^>]*><span[^>]*>6<\/span>/);
  });

  it("renders LogDateRangeFilter as a single standard range DatePicker preserving start/end timestamps", () => {
    const html = renderToStaticMarkup(
      <IntlProvider locale="zh-CN" timeZone="UTC" messages={messages}>
        <LogDateRangeFilter
          endAt="2026-12-06T15:59:59.999Z"
          onChange={() => {}}
          startAt="2026-12-01T00:00:00.000Z"
        />
      </IntlProvider>,
    );

    expect(html).toContain('data-slot="date-picker"');
    expect(html).toContain('data-mode="range"');
    expect(html).toContain('aria-label="开始日期"');
    expect(html).toContain('aria-label="结束日期"');
  });
});
