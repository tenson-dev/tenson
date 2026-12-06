import type { OnChangeFn, SortingState } from "@tanstack/react-table";

export interface TableSearchParams {
  page: number;
  pageSize: number;
  keyword?: string;
  phone?: string;
  sortBy?: string;
  sortOrder: "asc" | "desc";
  deptId?: number;
  status?: string;
  isBuiltin?: "true" | "false";
  noticeType?: "notice" | "announcement";
  action?: string;
  impersonatedOnly?: "true" | "false";
  statusCode?: number;
  startAt?: string;
  endAt?: string;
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
  const phone =
    typeof record.phone === "string" && record.phone.trim().length > 0
      ? record.phone.trim()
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
  const action =
    typeof record.action === "string" && record.action.trim().length > 0
      ? record.action.trim()
      : undefined;
  const impersonatedOnly =
    record.impersonatedOnly === "true" || record.impersonatedOnly === true
      ? ("true" as const)
      : record.impersonatedOnly === "false" || record.impersonatedOnly === false
        ? ("false" as const)
        : undefined;
  const parsedStatusCode = parseOptionalPositiveInt(record.statusCode);
  const statusCode =
    parsedStatusCode !== undefined && parsedStatusCode >= 100 && parsedStatusCode <= 599
      ? parsedStatusCode
      : undefined;
  const startAt =
    typeof record.startAt === "string" &&
    record.startAt.trim().length > 0 &&
    !Number.isNaN(Date.parse(record.startAt.trim()))
      ? record.startAt.trim()
      : undefined;
  const endAt =
    typeof record.endAt === "string" &&
    record.endAt.trim().length > 0 &&
    !Number.isNaN(Date.parse(record.endAt.trim()))
      ? record.endAt.trim()
      : undefined;

  return {
    page,
    pageSize,
    sortOrder,
    ...(keyword ? { keyword } : {}),
    ...(phone ? { phone } : {}),
    ...(sortBy ? { sortBy } : {}),
    ...(deptId !== undefined ? { deptId } : {}),
    ...(status ? { status } : {}),
    ...(isBuiltin ? { isBuiltin } : {}),
    ...(noticeType ? { noticeType } : {}),
    ...(action ? { action } : {}),
    ...(impersonatedOnly ? { impersonatedOnly } : {}),
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(startAt ? { startAt } : {}),
    ...(endAt ? { endAt } : {}),
  };
}

export interface SerializedTableSearchParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  phone?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  deptId?: number;
  status?: string;
  isBuiltin?: "true" | "false";
  noticeType?: "notice" | "announcement";
  action?: string;
  impersonatedOnly?: "true" | "false";
  statusCode?: number;
  startAt?: string;
  endAt?: string;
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
  if (params.phone && params.phone.trim().length > 0) {
    result.phone = params.phone.trim();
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
  if (params.action && params.action.trim().length > 0) {
    result.action = params.action.trim();
  }
  if (params.impersonatedOnly === "true" || params.impersonatedOnly === "false") {
    result.impersonatedOnly = params.impersonatedOnly;
  }
  if (
    params.statusCode !== undefined &&
    Number.isInteger(params.statusCode) &&
    params.statusCode >= 100 &&
    params.statusCode <= 599
  ) {
    result.statusCode = params.statusCode;
  }
  if (params.startAt && params.startAt.trim().length > 0) {
    result.startAt = params.startAt.trim();
  }
  if (params.endAt && params.endAt.trim().length > 0) {
    result.endAt = params.endAt.trim();
  }
  return result;
}

export function buildSortingState(
  search: Pick<TableSearchParams, "sortBy" | "sortOrder">,
): SortingState {
  return search.sortBy ? [{ id: search.sortBy, desc: search.sortOrder === "desc" }] : [];
}

/**
 * Bridges TanStack Router URL Search Params with `DataTable` pagination and sorting state so
 * every server-paginated CRUD page shares identical URL-persistence behavior.
 */
export function createUrlTableControls(
  rawSearch: SerializedTableSearchParams,
  navigateSearch: (next: SerializedTableSearchParams) => void,
) {
  const search = parseTableSearchParams(rawSearch);
  const sorting = buildSortingState(search);

  const updateSearch = (patch: Partial<TableSearchParams>) => {
    navigateSearch(
      serializeTableSearchParams({
        ...search,
        ...patch,
      }),
    );
  };

  const onPaginationChange = ({ page, pageSize }: { page: number; pageSize: number }) => {
    updateSearch({ page, pageSize });
  };

  const onSortingChange: OnChangeFn<SortingState> = (updater) => {
    const next = typeof updater === "function" ? updater(sorting) : updater;
    const first = next[0];
    updateSearch({
      page: 1,
      sortBy: first?.id,
      sortOrder: first ? (first.desc ? "desc" : "asc") : "desc",
    });
  };

  return {
    search,
    sorting,
    updateSearch,
    onPaginationChange,
    onSortingChange,
  };
}
