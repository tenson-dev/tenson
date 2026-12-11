import {
  CascadeSelect,
  CascadeSelectInput,
  CascadeSelectItems,
  CascadeSelectList,
  CascadeSelectNav,
  CascadeSelectPanel,
  CascadeSelectTrigger,
  CascadeSelectValue,
  type CascadeSelectNode,
} from "@workspace/ui/blocks/cascade-select";
import { UiLocaleProvider } from "@workspace/ui/lib/locale";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const items: CascadeSelectNode[] = [
  { value: "jp", label: "Japan", children: [{ value: "tokyo", label: "Tokyo" }] },
];

describe("CascadeSelect package exports", () => {
  it("renders the selected path and the native form value", () => {
    const html = renderToStaticMarkup(
      <CascadeSelect items={items} defaultValue="tokyo" name="location">
        <CascadeSelectTrigger aria-label="Location">
          <CascadeSelectValue />
        </CascadeSelectTrigger>
      </CascadeSelect>,
    );

    expect(html).toContain('aria-label="Location"');
    expect(html).toMatch(/Japan.*Tokyo/);
    expect(html).toMatch(/<textarea\b[^>]*name="location"[^>]*>tokyo<\/textarea>/);
  });

  it.each([
    ["zh-CN", "搜索…"],
    ["en-US", "Search..."],
    ["ja-JP", "検索…"],
  ])("inherits %s for the search input when rendering on the server", (locale, placeholder) => {
    const html = renderToStaticMarkup(
      <UiLocaleProvider locale={locale}>
        <CascadeSelect items={items} inline>
          <CascadeSelectPanel>
            <CascadeSelectNav>
              <CascadeSelectInput />
            </CascadeSelectNav>
            <CascadeSelectList>
              <CascadeSelectItems />
            </CascadeSelectList>
          </CascadeSelectPanel>
        </CascadeSelect>
      </UiLocaleProvider>,
    );

    expect(html).toContain(`placeholder="${placeholder}"`);
    expect(html).toContain('role="combobox"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('data-slot="scroll-area"');
  });
});
