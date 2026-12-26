import type { ApiComponents } from "@tenson/api-client";
import { DEFAULT_LOCALE, type Locale } from "@tenson/shared/i18n";
import { useMemo } from "react";
import { useLocale } from "use-intl";

import { $api } from "../api/client";

export type DictPublicItem = ApiComponents["schemas"]["DictPublicItem"];
type DictionaryTranslations = ApiComponents["schemas"]["DictionaryTranslations"];

export function getDictionaryText(
  defaultText: string,
  translations: DictionaryTranslations,
  locale: Locale,
): string {
  return locale === DEFAULT_LOCALE ? defaultText : translations[locale]?.trim() || defaultText;
}

const EMPTY_ITEMS: DictPublicItem[] = [];

export function useDict(code: string) {
  const locale = useLocale();
  const normalizedCode = code.trim().toLowerCase();
  const query = $api.useQuery(
    "get",
    "/api/dictionaries/by-code/{code}",
    {
      params: { path: { code: normalizedCode } },
    },
    {
      enabled: normalizedCode.length > 0,
      staleTime: 5 * 60_000,
    },
  );

  const cachedItems = query.data?.items ?? EMPTY_ITEMS;
  // Every label is already in the lookup cache, so Locale changes only project local data.
  const { items, map } = useMemo(() => {
    const items = cachedItems.map((item) => ({ ...item, label: item.labels[locale] }));
    return { items, map: new Map(items.map((item) => [item.value, item])) };
  }, [cachedItems, locale]);

  return {
    items,
    map,
    isLoading: query.isLoading,
  };
}
