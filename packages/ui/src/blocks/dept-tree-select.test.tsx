import { DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("@workspace/ui DeptTreeSelect SSR contract", () => {
  it("renders DeptTreeSelect with @workspace/ui Checkbox and Input primitives", () => {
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
