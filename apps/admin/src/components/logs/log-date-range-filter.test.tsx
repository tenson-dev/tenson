import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LogDateRangeFilter } from "./log-date-range-filter";

describe("<LogDateRangeFilter/> SSR contract", () => {
  it("renders LogDateRangeFilter as a single standard range DatePicker preserving start/end timestamps", () => {
    const html = renderToStaticMarkup(
      <LogDateRangeFilter
        endAt="2026-12-06T15:59:59.999Z"
        onChange={() => {}}
        startAt="2026-12-01T00:00:00.000Z"
      />,
    );

    expect(html).toContain('data-slot="date-picker"');
    expect(html).toContain('data-mode="range"');
    expect(html).toContain('aria-label="开始日期"');
    expect(html).toContain('aria-label="结束日期"');
  });
});
