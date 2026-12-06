import type { ApiComponents } from "@workspace/api-client";
import { useMemo } from "react";

import { $api } from "./api";

export type DictPublicItem = ApiComponents["schemas"]["DictPublicItem"];

const EMPTY_ITEMS: DictPublicItem[] = [];

export const DICT_LOOKUP_INVALIDATE_KEY = ["get", "/api/dictionaries/by-code/{code}"] as const;

export function useDict(code: string) {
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

  const items = query.data?.items ?? EMPTY_ITEMS;

  const map = useMemo(() => {
    const lookup = new Map<string, DictPublicItem>();
    for (const item of items) {
      lookup.set(item.value, item);
    }
    return lookup;
  }, [items]);

  return {
    items,
    map,
    isLoading: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
    getItem: (value: string | null | undefined): DictPublicItem | undefined =>
      value != null ? map.get(value) : undefined,
    getLabel: (value: string | null | undefined, fallback?: string): string => {
      if (value == null || value === "") return fallback ?? "-";
      return map.get(value)?.label ?? fallback ?? value;
    },
  };
}
