import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import { PasswordInput } from "@workspace/ui/components/password-input";
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { Toaster } from "@workspace/ui/components/toast";
import {
  createTooltipController,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

describe("@workspace/ui primitive defaults and accessibility contracts", () => {
  it("keeps shared tooltip triggers independently named before the first open", () => {
    const controller = createTooltipController<string>();
    const html = renderToStaticMarkup(
      <>
        <TooltipTrigger controller={controller} payload="复制">
          复制
        </TooltipTrigger>
        <TooltipTrigger controller={controller} payload="粘贴">
          粘贴
        </TooltipTrigger>
        <Tooltip controller={controller}>
          <TooltipContent<string>>{({ payload }) => payload ?? "操作提示"}</TooltipContent>
        </Tooltip>
      </>,
    );

    expect(html).toContain(">复制</button>");
    expect(html).toContain(">粘贴</button>");
    expect(html).not.toContain("aria-describedby");
    expect(html).toContain("操作提示");
  });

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
    expect(defaultSelect).toContain("transition-[opacity,scale,translate]");
    expect(defaultSelect).toContain("duration-150");
    expect(defaultSelect).toContain("data-starting-style:opacity-0");
    expect(defaultSelect).toContain("data-ending-style:opacity-0");
    expect(defaultSelect).not.toContain("data-open:animate-in");
    const selectContentClass =
      defaultSelect.match(/class="([^"]+)"\s+data-slot="select-content"/)?.[1]?.split(/\s+/) ?? [];
    expect(selectContentClass).toContain("w-fit");
    expect(selectContentClass).toContain("min-w-(--anchor-width)");
    expect(selectContentClass).toContain("max-w-(--available-width)");
    expect(selectContentClass).not.toContain("w-(--anchor-width)");
    expect(selectContentClass).not.toContain("min-w-36");
    expect(defaultSelect).toContain("min-w-0 flex-1 truncate");

    const customWidthSelect = renderToStaticMarkup(
      <Select items={items} open value="a">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={(state) => (state.open ? "min-w-0" : undefined)}>
          <SelectItem value="a">Alpha</SelectItem>
        </SelectContent>
      </Select>,
    );
    const customContentClass =
      customWidthSelect.match(/class="([^"]+)"\s+data-slot="select-content"/)?.[1]?.split(/\s+/) ??
      [];
    expect(customContentClass).toContain("min-w-0");
    expect(customContentClass).not.toContain("min-w-(--anchor-width)");
  });

  it("scopes positioned popup transitions to opacity, scale, and translate", () => {
    const dropdownHtml = renderToStaticMarkup(
      <DropdownMenu open>
        <DropdownMenuTrigger>操作</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>编辑</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    expect(dropdownHtml).toContain("transition-[opacity,scale,translate]");
    expect(dropdownHtml).toContain("data-starting-style:opacity-0");
    expect(dropdownHtml).not.toContain("data-open:animate-in");

    const popoverHtml = renderToStaticMarkup(
      <Popover open>
        <PopoverTrigger>详情</PopoverTrigger>
        <PopoverContent>内容</PopoverContent>
      </Popover>,
    );
    expect(popoverHtml).toContain("transition-[opacity,scale,translate]");
    expect(popoverHtml).toContain("data-starting-style:opacity-0");
    expect(popoverHtml).not.toContain("data-open:animate-in");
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
