// 每条路由初始化时都会注册 URL 校验器，不能让它提前加载表格视图。
import { functionalUpdate } from "@tanstack/react-router";
import type {
  ColumnFiltersState,
  OnChangeFn,
  PaginationState,
  SortingState,
} from "@workspace/ui/blocks/data-table";
import { isValid, parseISO } from "date-fns";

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

export type TableQueryParams<
  TSortBy extends string,
  TFilters extends FilterCodecMap,
> = ParsedFilterValues<TFilters> & {
  page: number;
  pageSize: number;
  sortBy?: TSortBy;
  sortOrder?: "asc" | "desc";
};

export interface TableSearchTableState {
  filterKey: string;
  columnFilters: ColumnFiltersState;
  globalFilter: string;
  pagination: PaginationState;
  sorting: SortingState;
  onColumnFiltersChange: OnChangeFn<ColumnFiltersState>;
  onGlobalFilterChange: OnChangeFn<string>;
  onPaginationChange: OnChangeFn<PaginationState>;
  onPageOverflow: (lastPage: number) => void;
  onSortingChange: OnChangeFn<SortingState>;
}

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
    if (trimmed.length === 0 || !isValid(parseISO(trimmed))) return undefined;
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
  toQuery: (search: TableSearchState<TSortBy, TFilters>) => TableQueryParams<TSortBy, TFilters>;
  validateSearch: (raw: Record<string, unknown>) => SerializedTableSearch<TSortBy, TFilters>;
  createControls: (
    rawSearch: Record<string, unknown>,
    navigateSearch: (
      update: (
        current: SerializedTableSearch<TSortBy, TFilters>,
      ) => SerializedTableSearch<TSortBy, TFilters>,
      replace?: boolean,
    ) => void,
  ) => {
    search: TableSearchState<TSortBy, TFilters>;
    query: TableQueryParams<TSortBy, TFilters>;
    updateSearch: (patch: Partial<TableSearchState<TSortBy, TFilters>>) => void;
    tableState: TableSearchTableState;
  };
}

/**
 * Declares a per-route, schema-driven URL Search Params codec for server-paginated `DataTable`
 * views. Enforces strict `sortBy` and filter whitelists symmetrically on parse, serialize, and API
 * query projection (`toQuery`), eliminating per-route query-building boilerplate.
 */
export function defineTableSearch<
  const TSortBy extends readonly string[] = readonly [],
  TFilters extends FilterCodecMap = Record<never, never>,
>(config: {
  sortBy?: TSortBy;
  defaultSortBy?: TSortBy[number];
  defaultSortOrder?: "asc" | "desc";
  defaultPageSize?: number;
  filters?: TFilters;
  columnFilters?: readonly (keyof TFilters & string)[];
}): TableSearchDefinition<TSortBy[number], TFilters> {
  type SortKey = TSortBy[number];
  type State = TableSearchState<SortKey, TFilters>;
  type Serialized = SerializedTableSearch<SortKey, TFilters>;
  type QueryParams = TableQueryParams<SortKey, TFilters>;

  const allowedSortBy = new Set<string>(config.sortBy ?? []);
  const defaultSortBy = config.defaultSortBy;
  const defaultPageSize = config.defaultPageSize ?? DEFAULT_PAGE_SIZE;
  const defaultSortOrder: "asc" | "desc" = config.defaultSortOrder ?? "desc";
  const columnFilterKeys = config.columnFilters ?? [];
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
    const pageSize = parsePositiveInt(raw.pageSize, defaultPageSize, MAX_PAGE_SIZE);
    const sortBy = parseSortBy(raw.sortBy);
    const sortOrder: "asc" | "desc" =
      raw.sortOrder === "asc" ? "asc" : raw.sortOrder === "desc" ? "desc" : defaultSortOrder;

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

    const pageSize = parsePositiveInt(record.pageSize, defaultPageSize, MAX_PAGE_SIZE);
    if (pageSize !== defaultPageSize) {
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

  function toQuery(search: State): QueryParams {
    const result: Record<string, unknown> = {
      page: search.page,
      pageSize: search.pageSize,
    };

    for (const [key] of filterEntries) {
      const value = search[key];
      if (value !== undefined) {
        result[key] = value;
      }
    }

    const effectiveSortBy = search.sortBy ?? defaultSortBy;
    if (effectiveSortBy !== undefined) {
      result.sortBy = effectiveSortBy;
      result.sortOrder = search.sortOrder;
    }

    return result as QueryParams;
  }

  function validateSearch(raw: Record<string, unknown>): Serialized {
    return serialize(parse(raw));
  }

  function buildColumnFilters(search: State): ColumnFiltersState {
    return columnFilterKeys.flatMap((id) => {
      const value = search[id];
      return value === undefined ? [] : [{ id, value: String(value) }];
    });
  }

  function buildPaginationState(search: State): PaginationState {
    return { pageIndex: search.page - 1, pageSize: search.pageSize };
  }

  function createControls(
    rawSearch: Record<string, unknown>,
    navigateSearch: (update: (current: Serialized) => Serialized, replace?: boolean) => void,
  ) {
    const search = parse(rawSearch);

    const updateSearch = (
      patch: Partial<State> | ((current: State) => Record<string, unknown>),
    ) => {
      // A debounced search must preserve filters changed after the input event.
      navigateSearch((raw) => {
        const current = parse(raw);
        const next = typeof patch === "function" ? patch(current) : patch;
        return serialize({ ...current, ...next });
      });
    };

    const onGlobalFilterChange: OnChangeFn<string> = (updater) => {
      updateSearch((current) => ({
        keyword: functionalUpdate(updater, stringFilter.parse(current.keyword) ?? ""),
        page: 1,
      }));
    };

    const onColumnFiltersChange: OnChangeFn<ColumnFiltersState> = (updater) => {
      updateSearch((current) => {
        const next = functionalUpdate(updater, buildColumnFilters(current));
        const values = new Map(next.map(({ id, value }) => [id, value]));
        const filters = Object.fromEntries(columnFilterKeys.map((id) => [id, values.get(id)]));
        return { ...filters, page: 1 };
      });
    };

    const onPaginationChange: OnChangeFn<PaginationState> = (updater) => {
      updateSearch((current) => {
        const pagination = buildPaginationState(current);
        const { pageIndex, pageSize } = functionalUpdate(updater, pagination);
        return {
          page: pageSize === pagination.pageSize ? pageIndex + 1 : 1,
          pageSize,
        };
      });
    };

    const onSortingChange: OnChangeFn<SortingState> = (updater) => {
      updateSearch((current) => {
        const [first] = functionalUpdate(updater, buildSortingState(current));
        return {
          page: 1,
          sortBy: parseSortBy(first?.id),
          sortOrder: first?.desc === false ? "asc" : "desc",
        };
      });
    };

    return {
      search,
      query: toQuery(search),
      updateSearch,
      tableState: {
        // Department 等外部筛选不在 columnFilters 里。翻页、调整页大小和排序仍属于同一筛选范围。
        filterKey: JSON.stringify(filterEntries.map(([key]) => [key, search[key]])),
        columnFilters: buildColumnFilters(search),
        globalFilter: stringFilter.parse(search.keyword) ?? "",
        pagination: buildPaginationState(search),
        sorting: buildSortingState(search),
        onColumnFiltersChange,
        onGlobalFilterChange,
        onPaginationChange,
        onPageOverflow: (page: number) => {
          navigateSearch((current) => serialize({ ...parse(current), page }), true);
        },
        onSortingChange,
      },
    };
  }

  return {
    parse,
    serialize,
    toQuery,
    validateSearch,
    createControls,
  };
}
