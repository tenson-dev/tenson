export interface DataTableLabels {
  /** Placeholder text for `DataTableSearch`. */
  searchPlaceholder: string;
  /** Accessible label for the search input. */
  searchLabel: string;
  /** Accessible label for the search clear button. */
  clearSearch: string;
  /** Button label for `DataTableViewOptions`. */
  viewOptions: string;
  /** Menu group heading inside `DataTableViewOptions`. */
  toggleColumns: string;
  /** Reset action inside `DataTableViewOptions`. */
  resetView: string;
  /** Default heading shown by `DataTableEmpty`. */
  emptyTitle: string;
  /** Default description shown by `DataTableEmpty`. */
  emptyDescription: string;
  /** Accessible announcement while loading. */
  loading: string;
  /** Pagination page size label (e.g. "Rows per page"). */
  rowsPerPage: string;
  /** Pagination navigation landmark aria-label. */
  paginationLabel: string;
  /** Accessible label for the first page button. */
  firstPage: string;
  /** Accessible label for the previous page button. */
  previousPage: string;
  /** Accessible label for the next page button. */
  nextPage: string;
  /** Accessible label for the last page button. */
  lastPage: string;
  /** Page link aria-label formatter. */
  pageNumber: (page: number) => string;
  /** Record range summary formatter. */
  showingRange: (start: number, end: number, total: number) => string;
  /** Empty range summary when total is 0. */
  noResultsSummary: string;
  /** Selection count formatter (shown in selection bar and pagination). */
  selectedCount: (selected: number, total: number) => string;
  /** Clear selection button text. */
  clearSelection: string;
  /** Select all rows checkbox aria-label. */
  selectAllRows: string;
  /** Select single row checkbox aria-label. */
  selectRow: string;
  /** Expand all rows button aria-label. */
  expandAllRows: string;
  /** Collapse all rows button aria-label. */
  collapseAllRows: string;
  /** Expand single row button aria-label. */
  expandRow: string;
  /** Collapse single row button aria-label. */
  collapseRow: string;
  /** Column header menu actions. */
  sortAsc: string;
  sortDesc: string;
  clearSort: string;
  pinStart: string;
  pinEnd: string;
  unpin: string;
  hideColumn: string;
  /** Faceted filter clear action. */
  clearFilters: string;
  /** Column resize handle accessible label. */
  resizeColumn: (columnLabel: string) => string;
  /** Default column header label for `createActionsColumn`. */
  actionsColumn: string;
  /** Default aria-label for the overflow row actions menu trigger. */
  rowActions: string;
}

export const DEFAULT_DATA_TABLE_LABELS: DataTableLabels = {
  actionsColumn: "操作",
  clearFilters: "清除筛选",
  clearSearch: "清除搜索",
  clearSelection: "取消选择",
  clearSort: "清除排序",
  collapseAllRows: "收起所有行",
  collapseRow: "收起行",
  emptyDescription: "试试调整搜索或筛选条件。",
  emptyTitle: "暂无数据",
  expandAllRows: "展开所有行",
  expandRow: "展开行",
  firstPage: "第一页",
  hideColumn: "隐藏此列",
  lastPage: "最后一页",
  loading: "正在加载数据",
  nextPage: "下一页",
  noResultsSummary: "共 0 条记录",
  pageNumber: (page) => `第 ${page} 页`,
  paginationLabel: "表格分页",
  pinEnd: "固定到末尾",
  pinStart: "固定到开头",
  previousPage: "上一页",
  resetView: "重置视图",
  resizeColumn: (columnLabel) => `调整「${columnLabel}」列宽`,
  rowActions: "行操作",
  rowsPerPage: "每页条数",
  searchLabel: "搜索表格",
  searchPlaceholder: "搜索…",
  selectAllRows: "全选",
  selectRow: "选择当前行",
  selectedCount: (selected, total) => `已选 ${selected} 项，共 ${total} 项`,
  showingRange: (start, end, total) => `显示第 ${start}–${end} 条，共 ${total} 条`,
  sortAsc: "升序排列",
  sortDesc: "降序排列",
  toggleColumns: "切换可见列",
  unpin: "取消固定",
  viewOptions: "列显示",
};
