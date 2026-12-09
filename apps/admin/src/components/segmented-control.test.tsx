import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

it("renders a named group with its initial selection and native form fields", () => {
  const html = renderToStaticMarkup(
    <SegmentedControl<"list" | "grid">
      aria-label="视图"
      defaultValue="list"
      name="view"
      orientation="vertical"
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem
        className={({ checked }) => (checked ? "font-semibold" : undefined)}
        value="list"
      >
        列表
      </SegmentedControlItem>
      <SegmentedControlItem value="grid">网格</SegmentedControlItem>
    </SegmentedControl>,
  );

  expect(html).toContain('role="radiogroup"');
  expect(html).toContain('aria-label="视图"');
  expect(html).toContain('aria-orientation="vertical"');
  expect(html).toContain('data-slot="segmented-control-indicator"');
  expect(html).toMatch(/<button[^>]*aria-checked="true"[^>]*>列表<\/button>/);
  expect(html).toMatch(/<button[^>]*aria-checked="false"[^>]*>网格<\/button>/);
  expect(html).toContain("font-semibold");
  expect(html).toContain('type="radio"');
  expect(html).toContain('name="view"');
  expect(html).toContain('data-size="default"');
  expect(html).toContain("w-fit");
});

it("supports size='sm' and fullWidth variants for form layout alignment", () => {
  const html = renderToStaticMarkup(
    <SegmentedControl<"active" | "disabled">
      aria-label="状态"
      defaultValue="active"
      fullWidth
      size="sm"
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem value="active">启用</SegmentedControlItem>
      <SegmentedControlItem value="disabled">停用</SegmentedControlItem>
    </SegmentedControl>,
  );

  expect(html).toContain('data-size="sm"');
  expect(html).toContain('data-full-width="true"');
  expect(html).toContain("h-8");
  expect(html).toContain("w-full");
  expect(html).toContain("group-data-[full-width=true]/segmented-control:flex-1");
});
