import type { OnChangeFn, SortingState } from "@tanstack/react-table";

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export interface SearchFieldCodec<T> {
  parse: (raw: unknown) => T | undefined;
}

export type FilterCodecMap = Record<string, SearchFieldCodec<unknown>>;

type InferCodecValue<T> = T extends SearchFieldCodec<infer V> ? V : never;

type ParsedFilterValues<TFilters extends FilterCodecMap> = {
  [K in keyof TFilters]?: InferCodecValue<TFilters[K]>;
};

export type TableSearchState<
  TSortBy extends string,
  TFilters extends FilterCodecMap,
> = ParsedFilterValues<TFilters> & {
  page: number;
  pageSize: number;
  sortBy?: TSortBy;
  sortOrder: "asc" | "desc";
};

export type SerializedTableSearch<
  TSortBy extends string,
  TFilters extends FilterCodecMap,
> = ParsedFilterValues<TFilters> & {
  page?: number;
  pageSize?: number;
  sortBy?: TSortBy;
  sortOrder?: "asc" | "desc";
};

function parsePositiveInt(raw: unknown, fallback: number, max?: number): number {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  if (!Number.isInteger(num) || num < 1) {
    return fallback;
  }
  return max !== undefined ? Math.min(num, max) : num;
}

function parseOptionalPositiveInt(raw: unknown): number | undefined {
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
  return Number.isInteger(num) && num >= 1 ? num : undefined;
}

export const stringFilter: SearchFieldCodec<string> = {
  parse(raw) {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  },
};

export function enumFilter<const T extends readonly string[]>(
  allowed: T,
): SearchFieldCodec<T[number]> {
  const allowedSet = new Set<string>(allowed);
  return {
    parse(raw) {
      if (typeof raw !== "string") return undefined;
      const trimmed = raw.trim();
      return allowedSet.has(trimmed) ? (trimmed as T[number]) : undefined;
    },
  };
}

export const positiveIntFilter: SearchFieldCodec<number> = {
  parse(raw) {
    return parseOptionalPositiveInt(raw);
  },
};

export function intRangeFilter(min: number, max: number): SearchFieldCodec<number> {
  return {
    parse(raw) {
      const num =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" && raw.trim().length > 0
            ? Number(raw.trim())
            : Number.NaN;
      return Number.isInteger(num) && num >= min && num <= max ? num : undefined;
    },
  };
}

export const booleanStringFilter: SearchFieldCodec<"true" | "false"> = {
  parse(raw) {
    if (raw === "true" || raw === true) return "true";
    if (raw === "false" || raw === false) return "false";
    return undefined;
  },
};

export const isoDateFilter: SearchFieldCodec<string> = {
  parse(raw) {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || Number.isNaN(Date.parse(trimmed))) return undefined;
    return trimmed;
  },
};

export function buildSortingState(search: {
  sortBy?: string;
  sortOrder: "asc" | "desc";
}): SortingState {
  return search.sortBy ? [{ id: search.sortBy, desc: search.sortOrder === "desc" }] : [];
}

export interface TableSearchDefinition<TSortBy extends string, TFilters extends FilterCodecMap> {
  parse: (raw: Record<string, unknown>) => TableSearchState<TSortBy, TFilters>;
  serialize: (
    params: Partial<TableSearchState<TSortBy, TFilters>>,
  ) => SerializedTableSearch<TSortBy, TFilters>;
  validateSearch: (raw: Record<string, unknown>) => SerializedTableSearch<TSortBy, TFilters>;
  createControls: (
    rawSearch: Record<string, unknown>,
    navigateSearch: (next: SerializedTableSearch<TSortBy, TFilters>) => void,
  ) => {
    search: TableSearchState<TSortBy, TFilters>;
    sorting: SortingState;
    updateSearch: (patch: Partial<TableSearchState<TSortBy, TFilters>>) => void;
    onPaginationChange: (next: { page: number; pageSize: number }) => void;
    onSortingChange: OnChangeFn<SortingState>;
  };
}

/**
 * Declares a per-route, schema-driven URL Search Params codec for server-paginated `DataTable`
 * views. Enforces strict `sortBy` and filter whitelists symmetrically on both parse and serialize,
 * eliminating route-local type narrowing and preventing foreign URL params from leaking across pages.
 */
export function defineTableSearch<
  const TSortBy extends readonly string[] = readonly [],
  TFilters extends FilterCodecMap = Record<never, never>,
>(config: {
  sortBy?: TSortBy;
  filters?: TFilters;
}): TableSearchDefinition<TSortBy[number], TFilters> {
  type SortKey = TSortBy[number];
  type State = TableSearchState<SortKey, TFilters>;
  type Serialized = SerializedTableSearch<SortKey, TFilters>;

  const allowedSortBy = new Set<string>(config.sortBy ?? []);
  const filterEntries = Object.entries(config.filters ?? {}) as Array<
    [keyof TFilters & string, SearchFieldCodec<unknown>]
  >;

  function parseSortBy(raw: unknown): SortKey | undefined {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    return allowedSortBy.has(trimmed) ? (trimmed as SortKey) : undefined;
  }

  function parse(raw: Record<string, unknown>): State {
    const page = parsePositiveInt(raw.page, DEFAULT_PAGE);
    const pageSize = parsePositiveInt(raw.pageSize, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const sortBy = parseSortBy(raw.sortBy);
    const sortOrder: "asc" | "desc" = raw.sortOrder === "asc" ? "asc" : "desc";

    const state: Record<string, unknown> = {
      page,
      pageSize,
      sortOrder,
    };

    if (sortBy !== undefined) {
      state.sortBy = sortBy;
    }

    for (const [key, codec] of filterEntries) {
      const value = codec.parse(raw[key]);
      if (value !== undefined) {
        state[key] = value;
      }
    }

    return state as State;
  }

  function serialize(params: Partial<State>): Serialized {
    const result: Record<string, unknown> = {};
    const record = params as Record<string, unknown>;

    const page = parsePositiveInt(record.page, DEFAULT_PAGE);
    if (page > 1) {
      result.page = page;
    }

    const pageSize = parsePositiveInt(record.pageSize, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    if (pageSize !== DEFAULT_PAGE_SIZE) {
      result.pageSize = pageSize;
    }

    const sortBy = parseSortBy(record.sortBy);
    if (sortBy !== undefined) {
      result.sortBy = sortBy;
      result.sortOrder = record.sortOrder === "asc" ? "asc" : "desc";
    }

    for (const [key, codec] of filterEntries) {
      const value = codec.parse(record[key]);
      if (value !== undefined) {
        result[key] = value;
      }
    }

    return result as Serialized;
  }

  function validateSearch(raw: Record<string, unknown>): Serialized {
    return serialize(parse(raw));
  }

  function createControls(
    rawSearch: Record<string, unknown>,
    navigateSearch: (next: Serialized) => void,
  ) {
    const search = parse(rawSearch);
    const sorting = buildSortingState(search);

    const updateSearch = (patch: Partial<State>) => {
      navigateSearch(
        serialize({
          ...search,
          ...patch,
        }),
      );
    };

    const onPaginationChange = ({ page, pageSize }: { page: number; pageSize: number }) => {
      updateSearch({ page, pageSize } as Partial<State>);
    };

    const onSortingChange: OnChangeFn<SortingState> = (updater) => {
      const next = typeof updater === "function" ? updater(sorting) : updater;
      const first = next[0];
      updateSearch({
        page: 1,
        sortBy: parseSortBy(first?.id),
        sortOrder: first ? (first.desc ? "desc" : "asc") : "desc",
      } as Partial<State>);
    };

    return {
      search,
      sorting,
      updateSearch,
      onPaginationChange,
      onSortingChange,
    };
  }

  return {
    parse,
    serialize,
    validateSearch,
    createControls,
  };
}
