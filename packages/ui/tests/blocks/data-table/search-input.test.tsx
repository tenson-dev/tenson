// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DataTableSearchInput } from "@workspace/ui/blocks/data-table";
import { afterEach, it, expect, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps the newest search through a URL echo and cancels pending values on reset, clear and unmount", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const change = vi.fn();
  const search = (value: string) => (
    <DataTableSearchInput
      aria-label="Search"
      labels={{ clearSearch: "Clear" }}
      value={value}
      debounceMs={100}
      onValueChange={change}
    />
  );
  const { rerender, unmount } = render(search(""));
  const field = screen.getByLabelText<HTMLInputElement>("Search");
  const type = (value: string) => fireEvent.input(field, { target: { value } });
  const tick = () =>
    act(() => {
      vi.advanceTimersByTime(100);
    });

  type("a");
  tick();
  type("ab");
  rerender(search("a"));
  expect(field.value).toBe("ab");
  expect(change.mock.calls).toEqual([["a"]]);
  tick();
  expect(change.mock.calls).toEqual([["a"], ["ab"]]);

  type("abc");
  rerender(search("external"));
  expect(field.value).toBe("external");
  tick();
  type("abcd");
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(change.mock.calls).toEqual([["a"], ["ab"], [""]]);
  tick();
  type("abcde");
  unmount();
  tick();
  expect(change).toHaveBeenCalledTimes(3);
});
