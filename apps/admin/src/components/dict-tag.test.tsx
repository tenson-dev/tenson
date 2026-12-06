import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DICT_TAG_VARIANTS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { DictPublicItem } from "../lib/dict";
import { DictSelect, DictTag, DictTagView } from "./dict-tag";

const SAMPLE_ITEMS: DictPublicItem[] = [
  {
    label: "正常",
    value: "active",
    tagVariant: DICT_TAG_VARIANTS.SUCCESS,
    sortOrder: 10,
    isDefault: true,
  },
  {
    label: "停用",
    value: "disabled",
    tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
    sortOrder: 20,
    isDefault: false,
  },
];

describe("<DictTag/> & <DictTagView/> dictionary translation rendering", () => {
  it("translates known dictionary values into labeled semantic badges", () => {
    const activeHtml = renderToStaticMarkup(<DictTagView items={SAMPLE_ITEMS} value="active" />);
    expect(activeHtml).toContain("正常");
    expect(activeHtml).toContain('data-variant="success"');

    const disabledHtml = renderToStaticMarkup(
      <DictTagView items={SAMPLE_ITEMS} value="disabled" />,
    );
    expect(disabledHtml).toContain("停用");
    expect(disabledHtml).toContain('data-variant="destructive"');
  });

  it("falls back gracefully on unknown or empty values", () => {
    const unknownHtml = renderToStaticMarkup(<DictTagView items={SAMPLE_ITEMS} value="archived" />);
    expect(unknownHtml).toContain("archived");
    expect(unknownHtml).toContain('data-variant="secondary"');

    const customFallbackHtml = renderToStaticMarkup(
      <DictTagView fallback="未知状态" items={SAMPLE_ITEMS} value={null} />,
    );
    expect(customFallbackHtml).toContain("未知状态");

    const emptyHtml = renderToStaticMarkup(<DictTagView items={SAMPLE_ITEMS} value={undefined} />);
    expect(emptyHtml).toContain("-");
  });

  it("renders a safe loading badge while dictionary data is pending and avoids permanent loading on empty code", () => {
    const loadingHtml = renderToStaticMarkup(<DictTagView isLoading items={[]} value="active" />);
    expect(loadingHtml).toContain("active");
    expect(loadingHtml).toContain('data-variant="secondary"');
    expect(loadingHtml).toContain('data-loading="true"');
    expect(loadingHtml).toContain('aria-busy="true"');

    const loadingWithoutValue = renderToStaticMarkup(<DictTagView isLoading items={[]} value="" />);
    expect(loadingWithoutValue).toContain("加载中...");
    expect(loadingWithoutValue).toContain('data-loading="true"');

    const queryClient = new QueryClient();
    queryClient.setQueryData(
      [
        "get",
        "/api/dictionaries/by-code/{code}",
        { params: { path: { code: "sys_user_status" } } },
      ],
      { code: "sys_user_status", items: SAMPLE_ITEMS },
    );

    // Connected <DictTag/> renders cleanly inside QueryClientProvider with seeded cache
    const connectedHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DictTag code="sys_user_status" value="active" />
      </QueryClientProvider>,
    );
    expect(connectedHtml).toContain("正常");
    expect(connectedHtml).toContain('data-variant="success"');

    // Empty code (disabled query) must NOT stay stuck in loading state
    const emptyCodeHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DictTag code="" value="" />
      </QueryClientProvider>,
    );
    expect(emptyCodeHtml).toContain("-");
    expect(emptyCodeHtml).not.toContain("加载中...");
    expect(emptyCodeHtml).not.toContain('data-loading="true"');
  });

  it("renders <DictSelect/> using @workspace/ui Select and preserves unknown, known, and all-option labels", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      [
        "get",
        "/api/dictionaries/by-code/{code}",
        { params: { path: { code: "sys_user_status" } } },
      ],
      { code: "sys_user_status", items: SAMPLE_ITEMS },
    );

    const unknownHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DictSelect
          allLabel="全部状态"
          ariaLabel="状态筛选"
          code="sys_user_status"
          includeAll
          onChange={() => {}}
          value="archived"
        />
      </QueryClientProvider>,
    );

    expect(unknownHtml).toContain('aria-label="状态筛选"');
    expect(unknownHtml).toContain('role="combobox"');
    expect(unknownHtml).toContain("archived");
    expect(unknownHtml).not.toContain("<select");

    const knownHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DictSelect
          allLabel="全部状态"
          code="sys_user_status"
          includeAll
          onChange={() => {}}
          value="active"
        />
      </QueryClientProvider>,
    );
    expect(knownHtml).toContain("正常");

    const allHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DictSelect
          allLabel="全部状态"
          code="sys_user_status"
          includeAll
          onChange={() => {}}
          value=""
        />
      </QueryClientProvider>,
    );
    expect(allHtml).toContain("全部状态");
  });
});
