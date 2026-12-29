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
} from "@tenson/ui/blocks/cascade-select";
import { cleanup, render, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function locationView(props: CascadeSelectSingleProps) {
  return (
    <CascadeSelect inline name="location" {...props}>
      <CascadeSelectPanel>
        <CascadeSelectNav>
          <CascadeSelectInput aria-label="Location" />
        </CascadeSelectNav>
        <CascadeSelectList>
          <CascadeSelectItems />
        </CascadeSelectList>
      </CascadeSelectPanel>
    </CascadeSelect>
  );
}

it("reports the current path and form value after changing the selection handler", async () => {
  const tokyo = { value: "tokyo", label: "Tokyo" };
  const japan = { value: "jp", label: "Japan", children: [tokyo] };
  const items = [japan];
  const previous = vi.fn();
  const current = vi.fn();
  const { rerender, container } = render(locationView({ items, onValueChange: previous }));
  await userEvent.click(within(container).getByRole("option", { name: /Japan/u }));
  rerender(locationView({ items, onValueChange: current }));
  await userEvent.click(within(container).getByRole("option", { name: /Tokyo/u }));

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
  const { rerender, container } = render(
    locationView({ items: [], loadKey: "old", getChildren: loadPrevious }),
  );
  await waitFor(() => expect(loadPrevious).toHaveBeenCalledOnce());

  rerender(
    locationView({
      items: [],
      loadKey: "new",
      getChildren: () => [{ value: "osaka", label: "Osaka" }],
    }),
  );
  expect((await within(container).findByRole("option")).textContent).toContain("Osaka");

  await act(async () => old.resolve([{ value: "tokyo", label: "Tokyo" }]));
  expect((await within(container).findByRole("option")).textContent).toContain("Osaka");
  expect(within(container).queryByText("Tokyo")).toBeNull();
});

it("reports only failures for the active search", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const first = Promise.withResolvers<CascadeSelectNode[]>();
  const second = Promise.withResolvers<CascadeSelectNode[]>();
  const onLoadError = vi.fn();
  const onSearch = vi.fn((query: string) => (query === "To" ? first.promise : second.promise));
  const { rerender } = render(locationView({ items: [] }));
  async function search(inputValue: string) {
    rerender(locationView({ items: [], inputValue, onSearch, searchDebounce: 50, onLoadError }));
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

it("warns only once when virtualization is requested without a renderer", async () => {
  vi.useFakeTimers();
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const items: CascadeSelectNode[] = [];
  const { rerender } = render(locationView({ items, virtualize: true }));
  await vi.advanceTimersByTimeAsync(0);
  rerender(locationView({ items, virtualize: false }));
  rerender(locationView({ items, virtualize: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("no windowing renderer"));
});

it("re-runs remote search when the controlled path or loadKey changes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const onSearch = vi.fn(async (query: string, { path }: { path: string[] }) => [
    { value: `${path.join("/")}:${query}`, label: `Hit ${path.join("/") || "root"} ${query}` },
  ]);
  const { rerender, container } = render(
    locationView({
      items: [],
      inputValue: "word",
      path: ["a"],
      loadKey: "v1",
      onSearch,
      searchDebounce: 20,
    }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(onSearch).toHaveBeenCalledTimes(1);
  expect(within(container).getByRole("option", { name: /Hit a word/u })).toBeTruthy();

  rerender(
    locationView({
      items: [],
      inputValue: "word",
      path: ["b"],
      loadKey: "v1",
      onSearch,
      searchDebounce: 20,
    }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(onSearch).toHaveBeenCalledTimes(2);
  expect(within(container).getByRole("option", { name: /Hit b word/u })).toBeTruthy();

  rerender(
    locationView({
      items: [],
      inputValue: "word",
      path: ["b"],
      loadKey: "v2",
      onSearch,
      searchDebounce: 20,
    }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(onSearch).toHaveBeenCalledTimes(3);
  expect(within(container).getByRole("option", { name: /Hit b word/u })).toBeTruthy();
});
