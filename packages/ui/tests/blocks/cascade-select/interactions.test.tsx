// @vitest-environment happy-dom
import {
  CascadeSelect,
  CascadeSelectInput,
  CascadeSelectItems,
  CascadeSelectList,
  CascadeSelectNav,
  CascadeSelectPanel,
  type CascadeSelectNode,
  type CascadeSelectSingleProps,
} from "@workspace/ui/blocks/cascade-select";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function renderLocation(props: CascadeSelectSingleProps) {
  await act(async () => {
    root.render(
      <CascadeSelect inline name="location" {...props}>
        <CascadeSelectPanel>
          <CascadeSelectNav>
            <CascadeSelectInput aria-label="Location" />
          </CascadeSelectNav>
          <CascadeSelectList>
            <CascadeSelectItems />
          </CascadeSelectList>
        </CascadeSelectPanel>
      </CascadeSelect>,
    );
  });
}

function option() {
  return container.querySelector<HTMLElement>('[role="option"]');
}

it("reports the current path and form value after changing the selection handler", async () => {
  const tokyo = { value: "tokyo", label: "Tokyo" };
  const japan = { value: "jp", label: "Japan", children: [tokyo] };
  const items = [japan];
  const previous = vi.fn();
  const current = vi.fn();
  await renderLocation({ items, onValueChange: previous });
  expect(option()?.textContent).toContain("Japan");
  await act(async () => option()!.click());
  await renderLocation({ items, onValueChange: current });
  expect(option()?.textContent).toContain("Tokyo");
  await act(async () => option()!.click());

  expect(previous).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledExactlyOnceWith(
    "tokyo",
    expect.objectContaining({
      path: [japan, tokyo],
      reason: "select",
    }),
  );
  expect(container.querySelector<HTMLTextAreaElement>('[name="location"]')?.value).toBe("tokyo");
});

it("keeps the new level when a previous data source responds late", async () => {
  const old = Promise.withResolvers<CascadeSelectNode[]>();
  const loadPrevious = vi.fn(() => old.promise);
  await renderLocation({ items: [], loadKey: "old", getChildren: loadPrevious });
  expect(loadPrevious).toHaveBeenCalledOnce();

  await renderLocation({
    items: [],
    loadKey: "new",
    getChildren: () => [{ value: "osaka", label: "Osaka" }],
  });
  expect(option()?.textContent).toContain("Osaka");

  await act(async () => old.resolve([{ value: "tokyo", label: "Tokyo" }]));
  expect(option()?.textContent).toContain("Osaka");
  expect(container.textContent).not.toContain("Tokyo");
});

it("reports only failures for the active search", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const first = Promise.withResolvers<CascadeSelectNode[]>();
  const second = Promise.withResolvers<CascadeSelectNode[]>();
  const onLoadError = vi.fn();
  const onSearch = vi.fn((query: string) => (query === "To" ? first.promise : second.promise));
  async function search(inputValue: string) {
    await renderLocation({ items: [], inputValue, onSearch, searchDebounce: 50, onLoadError });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
  }

  await search("To");
  await search("Tokyo");
  expect(onSearch).toHaveBeenCalledTimes(2);
  await act(async () => first.reject(new Error("stale")));
  expect(onLoadError).not.toHaveBeenCalled();
  const error = new Error("search failed");
  await act(async () => second.reject(error));
  expect(onLoadError).toHaveBeenCalledExactlyOnceWith(error, { parent: null, reason: "search" });
});
