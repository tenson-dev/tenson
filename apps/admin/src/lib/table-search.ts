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

export function parseTableSearchParams(raw: Record<string, unknown>): TableSearchParams {
  const page = parsePositiveInt(raw.page, DEFAULT_PAGE);
  const pageSize = parsePositiveInt(raw.pageSize, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const keyword =
    typeof raw.keyword === "string" && raw.keyword.trim().length > 0
      ? raw.keyword.trim()
      : undefined;
  const sortBy =
    typeof raw.sortBy === "string" && raw.sortBy.trim().length > 0 ? raw.sortBy.trim() : undefined;
  const sortOrder: "asc" | "desc" = raw.sortOrder === "asc" ? "asc" : "desc";
  const deptId = parseOptionalPositiveInt(raw.deptId);
  const status =
    typeof raw.status === "string" && raw.status.trim().length > 0 ? raw.status.trim() : undefined;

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

export function serializeTableSearchParams(
  params: Partial<TableSearchParams>,
): Record<string, string | number | undefined> {
  const result: Record<string, string | number | undefined> = {};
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
