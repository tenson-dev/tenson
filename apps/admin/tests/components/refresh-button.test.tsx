// @vitest-environment happy-dom

import { render, cleanup, screen, fireEvent } from "@testing-library/react";
import type { ComponentProps } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RefreshButton } from "@/components/feedback/refresh-button";
import { loadAdminMessages } from "@/i18n/messages";

afterEach(cleanup);
async function renderButton(
  props: ComponentProps<typeof RefreshButton>,
  locale: "zh-CN" | "en-US" | "ja-JP" = "en-US",
): Promise<HTMLButtonElement> {
  const messages = await loadAdminMessages(locale);
  render(
    <IntlProvider locale={locale} messages={messages} timeZone="UTC">
      <RefreshButton {...props} />
    </IntlProvider>,
  );
  return screen.getByRole<HTMLButtonElement>("button");
}

describe("RefreshButton", () => {
  it("renders the unified localized label and invokes onRefresh on click", async () => {
    const onRefresh = vi.fn();
    const button = await renderButton({ onRefresh }, "en-US");

    expect(button.textContent).toBe("Refresh");
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-busy")).toBeNull();

    fireEvent.click(button);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["zh-CN", "刷新"],
    ["ja-JP", "更新"],
  ] as const)("renders the %s default label", async (locale, label) => {
    const button = await renderButton({ onRefresh: vi.fn() }, locale);
    expect(button.textContent).toBe(label);
  });

  it("disables the button, sets aria-busy, and spins the icon while refreshing", async () => {
    const onRefresh = vi.fn();
    const button = await renderButton({ onRefresh, refreshing: true }, "en-US");

    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");

    fireEvent.click(button);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
