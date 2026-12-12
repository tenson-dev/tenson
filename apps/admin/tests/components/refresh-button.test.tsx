// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RefreshButton } from "@/components/refresh-button";
import { loadAdminMessages } from "@/i18n/messages";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function renderButton(
  props: ComponentProps<typeof RefreshButton>,
  locale: "zh-CN" | "en-US" | "ja-JP" = "en-US",
): Promise<HTMLButtonElement> {
  const messages = await loadAdminMessages(locale);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <IntlProvider locale={locale} messages={messages} timeZone="UTC">
        <RefreshButton {...props} />
      </IntlProvider>,
    );
  });
  const button = container.querySelector("button");
  if (!button) throw new Error("RefreshButton did not render a button");
  return button;
}

describe("RefreshButton", () => {
  it("renders the unified localized label and invokes onRefresh on click", async () => {
    const onRefresh = vi.fn();
    const button = await renderButton({ onRefresh }, "en-US");

    expect(button.textContent).toBe("Refresh");
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-busy")).toBeNull();

    act(() => button.click());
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

    act(() => button.click());
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
