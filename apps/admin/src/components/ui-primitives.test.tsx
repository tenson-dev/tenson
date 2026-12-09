import { createActionsColumn, DataTable, DataTableContent } from "@workspace/ui/blocks/data-table";
import { DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { Toaster } from "@workspace/ui/components/toast";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("@workspace/ui primitive defaults and deepened seams", () => {
  it("renders required indicator on FieldLabel and FieldTitle when required is set", () => {
    const requiredLabel = renderToStaticMarkup(
      <FieldLabel htmlFor="demo" required>
        登录用户名
      </FieldLabel>,
    );
    expect(requiredLabel).toContain('data-required="true"');
    expect(requiredLabel).toContain('aria-hidden="true"');
    expect(requiredLabel).toContain("text-destructive");
    expect(requiredLabel).toContain(">*</span>");

    const optionalLabel = renderToStaticMarkup(<FieldLabel htmlFor="opt">手机号</FieldLabel>);
    expect(optionalLabel).not.toContain('data-required="true"');
    expect(optionalLabel).not.toContain(">*</span>");
    expect(optionalLabel).not.toContain("text-destructive");

    const requiredTitle = renderToStaticMarkup(<FieldTitle required>归属部门</FieldTitle>);
    expect(requiredTitle).toContain('data-required="true"');
    expect(requiredTitle).toContain("text-destructive");
  });

  it("renders Input, Textarea, and SelectTrigger outlined by default with optional filled variant", () => {
    const defaultInput = renderToStaticMarkup(<Input aria-label="name" />);
    expect(defaultInput).toContain("border-input");
    expect(defaultInput).toContain("bg-background");
    expect(defaultInput).toContain('data-variant="default"');

    const filledInput = renderToStaticMarkup(<Input aria-label="filled" variant="filled" />);
    expect(filledInput).toContain('data-variant="filled"');
    expect(filledInput).toContain("bg-input/50");

    const defaultTextarea = renderToStaticMarkup(<Textarea aria-label="remark" />);
    expect(defaultTextarea).toContain("border-input");
    expect(defaultTextarea).toContain("bg-background");
    expect(defaultTextarea).toContain('data-variant="default"');

    const filledTextarea = renderToStaticMarkup(<Textarea aria-label="remark" variant="filled" />);
    expect(filledTextarea).toContain('data-variant="filled"');

    const items = [{ value: "a", label: "Alpha" }];
    const defaultSelect = renderToStaticMarkup(
      <Select items={items} open value="a">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Alpha</SelectItem>
        </SelectContent>
      </Select>,
    );
    expect(defaultSelect).toContain("border-input");
    expect(defaultSelect).toContain("bg-background");
    expect(defaultSelect).toContain('data-variant="default"');
    expect(defaultSelect).toContain('data-align-trigger="false"');
    expect(defaultSelect).toContain("p-1.5");
    expect(defaultSelect).toContain("duration-150");
  });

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

  it("renders createActionsColumn emptyContent when a row has no visible actions", () => {
    interface RowItem {
      id: string;
      protected: boolean;
    }

    const columns = [
      { accessorKey: "id", header: "ID" },
      createActionsColumn<RowItem>({
        header: "操作",
        maxInline: 1,
        emptyContent: (row) => (row.original.protected ? <span>受保护</span> : null),
        actions: (row) =>
          row.original.protected ? [] : [{ id: "edit", label: "编辑", onSelect: () => {} }],
      }),
    ];

    const html = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={[
          { id: "admin", protected: true },
          { id: "alice", protected: false },
        ]}
        enablePagination={false}
        enableSorting={false}
      >
        <DataTableContent />
      </DataTable>,
    );

    expect(html).toContain("受保护");
    expect(html).toContain("编辑");
  });

  it("renders @workspace/ui Toaster safely during SSR", () => {
    const html = renderToStaticMarkup(<Toaster />);
    expect(typeof html).toBe("string");
  });
});
