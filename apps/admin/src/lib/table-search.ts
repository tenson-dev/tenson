export interface TableSearchParams {
  page: number;
  pageSize: number;
  keyword?: string;
  sortBy?: string;
  sortOrder: "asc" | "desc";
  deptId?: number;
  status?: string;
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

  return {
    page,
    pageSize,
    sortOrder,
    ...(keyword ? { keyword } : {}),
    ...(sortBy ? { sortBy } : {}),
    ...(deptId !== undefined ? { deptId } : {}),
    ...(status ? { status } : {}),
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
  return result;
}
