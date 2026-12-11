import { FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import { PasswordInput } from "@workspace/ui/components/password-input";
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

describe("@workspace/ui primitive defaults and accessibility contracts", () => {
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

  it("synchronizes inputId to aria-controls on PasswordInput and NumberInput and forwards autoComplete", () => {
    const passwordHtml = renderToStaticMarkup(
      <PasswordInput
        autoComplete="new-password"
        inputId="user-create-password"
        onValueChange={() => {}}
        value=""
      />,
    );
    expect(passwordHtml).toContain('id="user-create-password"');
    expect(passwordHtml).toContain('aria-controls="user-create-password"');
    expect(passwordHtml).toContain('autoComplete="new-password"');

    const numberHtml = renderToStaticMarkup(
      <NumberInput
        aria-labelledby="sort-label"
        aria-describedby="sort-hint"
        controls="stacked"
        inputId="dept-create-sort"
        min={0}
        onValueChange={() => {}}
        value={0}
      />,
    );
    expect(numberHtml).toContain('id="dept-create-sort"');
    expect(numberHtml).toContain('aria-controls="dept-create-sort"');
    const numberControl = numberHtml.match(/<input[^>]+id="dept-create-sort"[^>]*>/)?.[0];
    expect(numberControl).toContain('aria-labelledby="sort-label"');
    expect(numberControl).toContain('aria-describedby="sort-hint"');
  });

  it("renders @workspace/ui Toaster safely during SSR", () => {
    const html = renderToStaticMarkup(<Toaster />);
    expect(typeof html).toBe("string");
  });
});
