// @vitest-environment happy-dom
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
} from "@tenson/ui/components/combobox";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);

it("passes the selected value and indexed options to the render slots", async () => {
  const items = [
    { value: "jp", label: "Japan" },
    { value: "sg", label: "Singapore" },
  ];
  render(
    <Combobox items={items} locale="en-US" defaultValue="jp">
      <ComboboxValue<string>>{(value) => value?.toUpperCase()}</ComboboxValue>
      <ComboboxInput aria-label="Country" />
      <ComboboxContent>
        <ComboboxList<(typeof items)[number]>>
          {(item, index) => (
            <ComboboxItem key={item.value} value={item.value} label={item.label}>
              {index + 1}. {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>,
  );
  expect(screen.getByText("JP")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Show options" }));
  fireEvent.click(await screen.findByText("2. Singapore"));
  expect(screen.getByText("SG")).toBeDefined();
});

it("exposes all selected values in multiple mode", () => {
  render(
    <Combobox multiple defaultValue={["jp", "sg"]}>
      <ComboboxValue<string, true>>{(values) => values.join(", ")}</ComboboxValue>
    </Combobox>,
  );
  expect(screen.getByText("jp, sg")).toBeDefined();
});
