import { DeptTreeSelect } from "@tenson/ui/blocks/dept-tree-select";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("@tenson/ui DeptTreeSelect SSR contract", () => {
  it("announces visible siblings and depths independently of missing parents", () => {
    const html = renderToStaticMarkup(
      <DeptTreeSelect
        nodes={[
          { id: 2, name: "A", parentId: 1 },
          { id: 3, name: "B", parentId: null },
        ]}
        value={null}
        onChange={() => {}}
      />,
    );
    expect(html.match(/aria-level="1"/g)).toHaveLength(2);
    expect(html.match(/aria-setsize="2"/g)).toHaveLength(2);
    expect(html).toContain('aria-posinset="2"');
  });
  it("renders DeptTreeSelect with @tenson/ui Checkbox and Input primitives", () => {
    const html = renderToStaticMarkup(
      <DeptTreeSelect
        mode="multiple"
        nodes={[
          {
            id: 1,
            parentId: null,
            name: "总公司",
            children: [{ id: 2, parentId: 1, name: "研发部", children: [] }],
          },
        ]}
        onChange={() => {}}
        value={[1]}
      />,
    );

    expect(html).toContain('data-slot="checkbox"');
    expect(html).toContain('role="checkbox"');
    expect(html).toContain('data-slot="input"');
    expect(html).toContain('data-slot="scroll-area"');
    expect(html).toContain("max-h-[inherit]");
    expect(html).toContain('for="');
  });
});
