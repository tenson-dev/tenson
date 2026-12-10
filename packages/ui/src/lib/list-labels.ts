"use client";

import type { ListAnnouncement } from "@ui-sdk/react/select";

import { type UiLabelProps, useUiLabels } from "./labels";
import { useUiLocale } from "./locale";

export function useListLabels({ locale, labels }: UiLabelProps<"list">) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("list", { locale: currentLocale, labels });
  const { loading } = useUiLabels("state", { locale: currentLocale });
  const formatter = new Intl.NumberFormat(currentLocale);

  return {
    announcement: (change: ListAnnouncement) => {
      if (change.type === "removed") return text.removed(change.label);
      if (change.loading) return loading;
      return change.count === 0
        ? text.empty
        : text.results(change.count, formatter.format(change.count));
    },
    more: (count: number) => text.more(formatter.format(count)),
  };
}
