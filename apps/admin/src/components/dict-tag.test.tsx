import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DICT_TAG_VARIANTS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { DictPublicItem } from "../lib/dict";
import { DictTag, DictTagView } from "./dict-tag";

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

  it("renders a safe loading badge while dictionary data is pending", () => {
    const loadingHtml = renderToStaticMarkup(<DictTagView isLoading items={[]} value="active" />);
    expect(loadingHtml).toContain("active");
    expect(loadingHtml).toContain('data-variant="secondary"');

    const loadingWithoutValue = renderToStaticMarkup(<DictTagView isLoading items={[]} value="" />);
    expect(loadingWithoutValue).toContain("加载中...");

    // Connected <DictTag/> renders cleanly inside QueryClientProvider with seeded cache
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      [
        "get",
        "/api/dictionaries/by-code/{code}",
        { params: { path: { code: "sys_user_status" } } },
      ],
      { code: "sys_user_status", items: SAMPLE_ITEMS },
    );
    const connectedHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DictTag code="sys_user_status" value="active" />
      </QueryClientProvider>,
    );
    expect(connectedHtml).toContain("正常");
    expect(connectedHtml).toContain('data-variant="success"');
  });
});
