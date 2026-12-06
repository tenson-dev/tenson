import {
  functionalUpdate,
  type ColumnFiltersState,
  type OnChangeFn,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";

export interface TableSearchParams {
  page: number;
  pageSize: number;
  keyword?: string;
  sortBy?: string;
  sortOrder: "asc" | "desc";
  deptId?: number;
  status?: string;
  isBuiltin?: "true" | "false";
  noticeType?: "notice" | "announcement";
}

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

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

export function parseTableSearchParams(
  raw: Record<string, unknown> | SerializedTableSearchParams,
): TableSearchParams {
  const record = raw as Record<string, unknown>;
  const page = parsePositiveInt(record.page, DEFAULT_PAGE);
  const pageSize = parsePositiveInt(record.pageSize, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const keyword =
    typeof record.keyword === "string" && record.keyword.trim().length > 0
      ? record.keyword.trim()
      : undefined;
  const sortBy =
    typeof record.sortBy === "string" && record.sortBy.trim().length > 0
      ? record.sortBy.trim()
      : undefined;
  const sortOrder: "asc" | "desc" = record.sortOrder === "asc" ? "asc" : "desc";
  const deptId = parseOptionalPositiveInt(record.deptId);
  const status =
    typeof record.status === "string" && record.status.trim().length > 0
      ? record.status.trim()
      : undefined;
  const isBuiltin =
    record.isBuiltin === "true" || record.isBuiltin === true
      ? ("true" as const)
      : record.isBuiltin === "false" || record.isBuiltin === false
        ? ("false" as const)
        : undefined;
  const noticeType =
    record.noticeType === "notice" || record.noticeType === "announcement"
      ? record.noticeType
      : undefined;

  return {
    page,
    pageSize,
    sortOrder,
    ...(keyword ? { keyword } : {}),
    ...(sortBy ? { sortBy } : {}),
    ...(deptId !== undefined ? { deptId } : {}),
    ...(status ? { status } : {}),
    ...(isBuiltin ? { isBuiltin } : {}),
    ...(noticeType ? { noticeType } : {}),
  };
}

export interface SerializedTableSearchParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  deptId?: number;
  status?: string;
  isBuiltin?: "true" | "false";
  noticeType?: "notice" | "announcement";
}

export function serializeTableSearchParams(
  params: Partial<TableSearchParams>,
): SerializedTableSearchParams {
  const result: SerializedTableSearchParams = {};
  if (params.page && params.page > 1) {
    result.page = params.page;
  }
  if (params.pageSize && params.pageSize !== DEFAULT_PAGE_SIZE) {
    result.pageSize = params.pageSize;
  }
  if (params.keyword && params.keyword.trim().length > 0) {
    result.keyword = params.keyword.trim();
  }
  if (params.sortBy && params.sortBy.trim().length > 0) {
    result.sortBy = params.sortBy.trim();
    result.sortOrder = params.sortOrder === "asc" ? "asc" : "desc";
  }
  if (params.deptId !== undefined && Number.isInteger(params.deptId) && params.deptId >= 1) {
    result.deptId = params.deptId;
  }
  if (params.status && params.status.trim().length > 0) {
    result.status = params.status.trim();
  }
  if (params.isBuiltin === "true" || params.isBuiltin === "false") {
    result.isBuiltin = params.isBuiltin;
  }
  if (params.noticeType === "notice" || params.noticeType === "announcement") {
    result.noticeType = params.noticeType;
  }
  return result;
}

export function buildSortingState(
  search: Pick<TableSearchParams, "sortBy" | "sortOrder">,
): SortingState {
  return search.sortBy ? [{ id: search.sortBy, desc: search.sortOrder === "desc" }] : [];
}

function buildColumnFilters(search: TableSearchParams): ColumnFiltersState {
  const { status, isBuiltin, noticeType } = search;
  return Object.entries({ status, isBuiltin, noticeType }).flatMap(([id, value]) =>
    value === undefined ? [] : [{ id, value }],
  );
}

function buildPaginationState(search: TableSearchParams): PaginationState {
  return { pageIndex: search.page - 1, pageSize: search.pageSize };
}

type UpdateSearch = (current: SerializedTableSearchParams) => SerializedTableSearchParams;

/**
 * Translate table controls into the URL parameters used by the server queries.
 */
export function createUrlTableControls(
  rawSearch: SerializedTableSearchParams,
  navigateSearch: (update: UpdateSearch) => void,
) {
  const search = parseTableSearchParams(rawSearch);

  const updateSearch = (
    patch:
      | Partial<TableSearchParams>
      | ((current: TableSearchParams) => Partial<TableSearchParams>),
  ) => {
    // Read the router's current search so a pending keyword update preserves a recent filter choice.
    navigateSearch((raw) => {
      const current = parseTableSearchParams(raw);
      const next = typeof patch === "function" ? patch(current) : patch;
      return serializeTableSearchParams({ ...current, ...next });
    });
  };

  const onGlobalFilterChange: OnChangeFn<string> = (updater) => {
    updateSearch((current) => ({
      keyword: functionalUpdate(updater, current.keyword ?? ""),
      page: 1,
    }));
  };

  const onColumnFiltersChange: OnChangeFn<ColumnFiltersState> = (updater) => {
    updateSearch((current) => {
      const next = functionalUpdate(updater, buildColumnFilters(current));
      const { status, isBuiltin, noticeType } = parseTableSearchParams(
        Object.fromEntries(next.map(({ id, value }) => [id, value])),
      );
      return { status, isBuiltin, noticeType, page: 1 };
    });
  };

  const onPaginationChange: OnChangeFn<PaginationState> = (updater) => {
    updateSearch((current) => {
      const pagination = buildPaginationState(current);
      const { pageIndex, pageSize } = functionalUpdate(updater, pagination);
      // Each change to the page size restarts the server list on the first page.
      return { page: pageSize === pagination.pageSize ? pageIndex + 1 : 1, pageSize };
    });
  };

  const onSortingChange: OnChangeFn<SortingState> = (updater) => {
    updateSearch((current) => {
      const [first] = functionalUpdate(updater, buildSortingState(current));
      return {
        page: 1,
        sortBy: first?.id,
        sortOrder: first ? (first.desc ? "desc" : "asc") : "desc",
      };
    });
  };

  return {
    search,
    updateSearch,
    tableState: {
      columnFilters: buildColumnFilters(search),
      globalFilter: search.keyword ?? "",
      onColumnFiltersChange,
      onGlobalFilterChange,
      onPaginationChange,
      onSortingChange,
      pagination: buildPaginationState(search),
      sorting: buildSortingState(search),
    },
  };
}
