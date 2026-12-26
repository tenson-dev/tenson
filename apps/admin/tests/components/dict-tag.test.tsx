import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DICT_TAG_VARIANTS } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { DataTable } from "@tenson/ui/blocks/data-table";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { DataTableDictionaryFilter } from "@/components/table/data-table-dictionary-filter";
import { DictSelect, DictTag, DictTagView } from "@/components/table/dict-tag";
import en from "@/i18n/messages/en-US";
import ja from "@/i18n/messages/ja-JP";
import zh from "@/i18n/messages/zh-CN";
import {
  DICT_LOOKUP_QUERY_KEY,
  INVALIDATE_SCOPES,
  invalidateQueryScope,
} from "@/lib/api/query-keys";
import type { DictPublicItem } from "@/lib/table/dict";

const SAMPLE_ITEMS: DictPublicItem[] = [
  {
    label: "正常",
    labels: { "zh-CN": "正常", "en-US": "Active", "ja-JP": "有効" },
    value: "active",
    tagVariant: DICT_TAG_VARIANTS.SUCCESS,
    sortOrder: 10,
    isDefault: true,
  },
  {
    label: "停用",
    labels: { "zh-CN": "停用", "en-US": "Disabled", "ja-JP": "無効" },
    value: "disabled",
    tagVariant: DICT_TAG_VARIANTS.DESTRUCTIVE,
    sortOrder: 20,
    isDefault: false,
  },
];

const STATUS_LOOKUP_KEY = [
  ...DICT_LOOKUP_QUERY_KEY,
  { params: { path: { code: "sys_user_status" } } },
] as const;

const dictionaries = { "zh-CN": zh, "en-US": en, "ja-JP": ja };

function renderDictionary(children: ReactNode, queryClient: QueryClient, locale: Locale = "zh-CN") {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale={locale} messages={dictionaries[locale]} timeZone="UTC">
        {children}
      </IntlProvider>
    </QueryClientProvider>,
  );
}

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
    expect(loadingWithoutValue).toContain("加载中");
    const englishLoading = renderToStaticMarkup(
      <UiLocaleProvider locale="en-US">
        <DictTagView isLoading items={[]} value="" />
      </UiLocaleProvider>,
    );
    expect(englishLoading).toContain("Loading");
    expect(loadingWithoutValue).toContain('data-loading="true"');

    const queryClient = new QueryClient();
    queryClient.setQueryData(STATUS_LOOKUP_KEY, { code: "sys_user_status", items: SAMPLE_ITEMS });

    // Connected <DictTag/> renders cleanly inside QueryClientProvider with seeded cache
    const connectedHtml = renderDictionary(
      <DictTag code="sys_user_status" value="active" />,
      queryClient,
    );
    expect(connectedHtml).toContain("正常");
    expect(connectedHtml).toContain('data-variant="success"');

    // Empty code (disabled query) must NOT stay stuck in loading state
    const emptyCodeHtml = renderDictionary(<DictTag code="" value="" />, queryClient);
    expect(emptyCodeHtml).toContain("-");
    expect(emptyCodeHtml).not.toContain("加载中");
    expect(emptyCodeHtml).not.toContain('data-loading="true"');
  });

  it("projects the cached labels into the badge, select and table filter after a Locale change", async () => {
    const queryClient = new QueryClient();
    const cachedDictionary = { code: "sys_user_status", items: SAMPLE_ITEMS };
    queryClient.setQueryData(STATUS_LOOKUP_KEY, cachedDictionary);

    for (const [locale, expected] of [
      ["zh-CN", "正常"],
      ["en-US", "Active"],
      ["ja-JP", "有効"],
    ] as const) {
      expect(
        renderDictionary(<DictTag code="sys_user_status" value="active" />, queryClient, locale),
      ).toContain(expected);
      expect(
        renderDictionary(
          <DictSelect code="sys_user_status" onChange={() => {}} value="active" />,
          queryClient,
          locale,
        ),
      ).toContain(expected);
      expect(
        renderDictionary(
          <DataTable
            columns={[{ accessorKey: "status" }]}
            data={[{ status: "active" }]}
            defaultColumnFilters={[{ id: "status", value: "active" }]}
            toolbar={
              <DataTableDictionaryFilter code="sys_user_status" columnId="status" title="Status" />
            }
          />,
          queryClient,
          locale,
        ),
      ).toContain(expected);
    }

    await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.locale);
    expect(queryClient.getQueryData(STATUS_LOOKUP_KEY)).toBe(cachedDictionary);
    expect(queryClient.getQueryState(STATUS_LOOKUP_KEY)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryCache().findAll({ queryKey: DICT_LOOKUP_QUERY_KEY })).toHaveLength(
      1,
    );
  });

  it("renders <DictSelect/> using @tenson/ui Select and preserves unknown, known, and all-option labels", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(STATUS_LOOKUP_KEY, { code: "sys_user_status", items: SAMPLE_ITEMS });

    const unknownHtml = renderDictionary(
      <DictSelect
        allLabel="全部状态"
        ariaLabel="状态筛选"
        code="sys_user_status"
        includeAll
        onChange={() => {}}
        value="archived"
      />,
      queryClient,
    );

    expect(unknownHtml).toContain('aria-label="状态筛选"');
    expect(unknownHtml).toContain('role="combobox"');
    expect(unknownHtml).toContain("archived");
    expect(unknownHtml).not.toContain("<select");

    const knownHtml = renderDictionary(
      <DictSelect
        allLabel="全部状态"
        code="sys_user_status"
        includeAll
        onChange={() => {}}
        value="active"
      />,
      queryClient,
    );
    expect(knownHtml).toContain("正常");

    const allHtml = renderDictionary(
      <DictSelect
        allLabel="全部状态"
        code="sys_user_status"
        includeAll
        onChange={() => {}}
        value=""
      />,
      queryClient,
    );
    expect(allHtml).toContain("全部状态");
    expect(
      renderDictionary(
        <DictSelect code="sys_user_status" includeAll onChange={() => {}} value="" />,
        queryClient,
        "en-US",
      ),
    ).toContain("All");
    expect(
      renderDictionary(
        <DictSelect code="sys_user_status" onChange={() => {}} value="" />,
        queryClient,
        "ja-JP",
      ),
    ).toContain("選択してください");
  });
});
