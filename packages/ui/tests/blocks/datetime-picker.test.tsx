// @vitest-environment happy-dom
import { DateTimePicker } from "@tenson/ui/blocks/datetime-picker";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("restores the default display, validity and submitted value on form reset", () => {
  const onChange = vi.fn();
  render(
    <form aria-label="Schedule">
      <DateTimePicker
        aria-label="Start"
        name="start"
        defaultValue="2026-01-15T14:30"
        onValueChange={onChange}
      />
    </form>,
  );
  const form = screen.getByRole<HTMLFormElement>("form");
  const input = screen.getByRole<HTMLInputElement>("textbox");
  const initial = input.value;
  fireEvent.input(input, { target: { value: "invalid" } });
  expect(input.checkValidity()).toBe(false);
  expect(new FormData(form).get("start")).toBe("");
  onChange.mockClear();
  fireEvent.reset(form);
  expect(input.value).toBe(initial);
  expect(input.checkValidity()).toBe(true);
  expect(new FormData(form).get("start")).toBe("2026-01-15T14:30");
  expect(onChange).not.toHaveBeenCalled();
});

it("uses the latest controlled value without resubscribing to the external form", () => {
  const picker = (value: string) => (
    <>
      <form aria-label="Schedule" id="schedule" />
      <DateTimePicker aria-label="Start" form="schedule" value={value} />
    </>
  );
  const { rerender } = render(picker("2026-01-15T14:30"));
  const form = screen.getByRole<HTMLFormElement>("form");
  using subscribe = vi.spyOn(form, "addEventListener");
  rerender(picker("2026-01-16T16:45"));
  const input = screen.getByRole<HTMLInputElement>("textbox");
  const formatted = input.value;
  fireEvent.focus(input);
  fireEvent.input(input, { target: { value: "2026-01-16 16:45" } });
  expect(input.value).toBe("2026-01-16 16:45");
  fireEvent.reset(form);
  expect(input.value).toBe(formatted);
  expect(subscribe).not.toHaveBeenCalledWith("reset", expect.any(Function));
});

it.each([
  ["aria-label", { "aria-label": "Start" }, { "aria-label": "End" }],
  ["aria-labelledby", { "aria-labelledby": "from" }, { "aria-labelledby": "to" }],
] as const)(
  "keeps the date picker named by %s while the popup opens and closes",
  async (_, from, to) => {
    const agent = createAgent();
    render(
      <>
        <span id="from">Start</span>
        <DateTimePicker {...from} locale="en-US" />
        <span id="to">End</span>
        <DateTimePicker {...to} locale="en-US" />
      </>,
    );
    const start = "Open date and time picker Start";
    const end = "Open date and time picker End";
    const pickers = () =>
      agent.snapshot().filter((entry) => !entry.offPage && entry.component === "popover");
    expect(pickers().map(({ label }) => label)).toEqual([start, end]);
    const pressStart = async () => {
      const result = await agent.act({ steps: [{ ref: start, action: "press" }] });
      expect(result.ok, result.error?.message).toBe(true);
    };
    await pressStart();
    expect(await screen.findByRole("dialog", { name: start })).toBeTruthy();
    expect(pickers().map(({ label }) => label)).toEqual([start, end]);
    await pressStart();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  },
);
