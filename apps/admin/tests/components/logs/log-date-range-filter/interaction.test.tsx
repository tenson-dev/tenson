import { render, cleanup } from "@testing-library/react";
// @vitest-environment happy-dom
import { act } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LogDateRangeFilter } from "@/components/logs/log-date-range-filter";
import messages from "@/i18n/messages/zh-CN";

describe("<LogDateRangeFilter/> timeZone alignment", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      timeZone: "America/New_York",
      expectedToday: "2026-12-11",
      expectedStartAt: "2026-12-11T05:00:00.000Z",
      expectedEndBefore: "2026-12-12T05:00:00.000Z",
    },
    {
      timeZone: "Pacific/Kiritimati",
      expectedToday: "2026-12-12",
      expectedStartAt: "2026-12-11T10:00:00.000Z",
      expectedEndBefore: "2026-12-12T10:00:00.000Z",
    },
  ])(
    "aligns calendar today highlight and presets with active timeZone ($timeZone)",
    ({ timeZone, expectedToday, expectedStartAt, expectedEndBefore }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-12T01:30:00.000Z"));

      const onChange = vi.fn();
      const { container } = render(
        <IntlProvider locale="zh-CN" timeZone={timeZone} messages={messages}>
          <LogDateRangeFilter onChange={onChange} />
        </IntlProvider>,
      );

      const trigger = container.querySelector<HTMLButtonElement>(
        '[data-slot="date-picker-trigger"]',
      );
      expect(trigger).not.toBeNull();

      act(() => {
        trigger?.click();
      });

      const todayCell = document.querySelector<HTMLElement>('[aria-current="date"][data-today]');
      expect(todayCell?.getAttribute("data-value")).toBe(expectedToday);

      const todayPreset = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-slot="date-picker-preset"]'),
      ).find((button) => button.textContent?.trim() === messages.regional.today);
      expect(todayPreset).toBeDefined();

      act(() => {
        todayPreset?.click();
      });

      expect(onChange).toHaveBeenCalledWith({
        startAt: expectedStartAt,
        endAt: undefined,
        endBefore: expectedEndBefore,
      });
    },
  );
});
