import { reorderMessage, type ReorderMessage } from "@ui-sdk/core";

import { uiLanguage, type UiLanguage } from "../../lib/locale";

export type DataTableLocale = string;

export type RowLabel<TRow> = string | ((row: TRow) => string);

export function resolveRowLabel<TRow>(rowLabel: RowLabel<TRow> | undefined, row: TRow) {
  const label = typeof rowLabel === "function" ? rowLabel(row) : rowLabel;
  return label?.trim() || undefined;
}

export interface DataTableLabels {
  /** Placeholder text for `DataTableSearch`. */
  searchPlaceholder: string;
  /** Accessible label for the search input. */
  searchLabel: string;
  /** Accessible label for the search clear button. */
  clearSearch: string;
  /** Button label for `DataTableViewOptions`. */
  viewOptions: string;
  /** Columns section heading inside the view settings. */
  toggleColumns: string;
  visibleColumnsCount: (visible: number, total: number) => string;
  rowDensity: string;
  densityCompact: string;
  densityDefault: string;
  densityComfortable: string;
  lastVisibleColumn: string;
  customizedView: string;
  dragColumn: (column: string) => string;
  moveColumnUp: (column: string) => string;
  moveColumnDown: (column: string) => string;
  announceColumnReorder: (message: ReorderMessage) => string;
  columnReorderHint: string;
  /** Reset action inside the view settings. */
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
  selectedAcrossPages: (selected: number, onPage: number) => string;
  selectAllPageRows: string;
  clearAllSelection: string;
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
  expandNamedRow: (name: string) => string;
  collapseNamedRow: (name: string) => string;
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
  rowActionsFor: (name: string) => string;
  rowAction: (action: string, name: string) => string;
}

function buildDataTableLabels(language: UiLanguage, locale: string): DataTableLabels {
  const formatNumber = (value: number) => new Intl.NumberFormat(locale).format(value);

  if (language === "en") {
    return {
      actionsColumn: "Actions",
      clearFilters: "Clear filters",
      clearSearch: "Clear search",
      clearSelection: "Clear selection",
      clearAllSelection: "Clear all selections",
      clearSort: "Clear sort",
      collapseAllRows: "Collapse all rows",
      collapseRow: "Collapse row",
      expandNamedRow: (name) => `Expand ${name}`,
      collapseNamedRow: (name) => `Collapse ${name}`,
      customizedView: "Custom view applied",
      announceColumnReorder: reorderMessage,
      columnReorderHint:
        "Press Space to pick up a column, arrow keys to move it, and Space to drop it. Press Escape to cancel.",
      dragColumn: (column) => `Reorder ${column} column`,
      moveColumnDown: (column) => `Move ${column} column down`,
      moveColumnUp: (column) => `Move ${column} column up`,
      densityComfortable: "Comfortable",
      densityCompact: "Compact",
      densityDefault: "Default",
      emptyDescription: "Try adjusting your search or filter criteria.",
      emptyTitle: "No results found",
      expandAllRows: "Expand all rows",
      expandRow: "Expand row",
      firstPage: "First page",
      hideColumn: "Hide column",
      lastVisibleColumn: "Keep at least one data column visible.",
      lastPage: "Last page",
      loading: "Loading table data",
      nextPage: "Next page",
      noResultsSummary: `${formatNumber(0)} results`,
      pageNumber: (page) => `Page ${formatNumber(page)}`,
      paginationLabel: "Table pagination",
      pinEnd: "Pin to end",
      pinStart: "Pin to start",
      previousPage: "Previous page",
      resetView: "Reset view",
      resizeColumn: (columnLabel) => `Resize ${columnLabel} column`,
      rowActions: "Row actions",
      rowActionsFor: (name) => `Actions for ${name}`,
      rowAction: (action, name) => `${action} ${name}`,
      rowDensity: "Row density",
      rowsPerPage: "Rows per page",
      searchLabel: "Search table",
      searchPlaceholder: "Search...",
      selectAllRows: "Select all rows",
      selectAllPageRows: "Select all available rows on this page",
      selectedAcrossPages: (selected, onPage) =>
        `${formatNumber(selected)} selected across pages, ${formatNumber(onPage)} on this page`,
      selectRow: "Select row",
      selectedCount: (selected, total) =>
        `${formatNumber(selected)} of ${formatNumber(total)} selected`,
      showingRange: (start, end, total) =>
        `Showing ${formatNumber(start)}–${formatNumber(end)} of ${formatNumber(total)}`,
      sortAsc: "Sort ascending",
      sortDesc: "Sort descending",
      toggleColumns: "Visible columns",
      visibleColumnsCount: (visible, total) =>
        `${formatNumber(visible)} of ${formatNumber(total)} visible`,
      unpin: "Unpin column",
      viewOptions: "View settings",
    };
  }

  if (language === "ja") {
    return {
      actionsColumn: "操作",
      clearFilters: "フィルターをクリア",
      clearSearch: "検索をクリア",
      clearSelection: "選択を解除",
      clearAllSelection: "すべての選択を解除",
      clearSort: "並べ替えを解除",
      collapseAllRows: "すべての行を折りたたむ",
      collapseRow: "行を折りたたむ",
      expandNamedRow: (name) => `${name} を展開`,
      collapseNamedRow: (name) => `${name} を折りたたむ`,
      customizedView: "カスタム表示を適用中",
      announceColumnReorder: ({ label, position, total, type }) =>
        `「${label}」列を${{ grab: "選択しました", move: "移動中", drop: "移動しました", cancel: "元に戻しました" }[type]}。${formatNumber(total)} 列中 ${formatNumber(position)} 番目です。`,
      columnReorderHint:
        "スペースキーで列を選択し、矢印キーで移動して、スペースキーで確定します。Esc キーで取り消せます。",
      dragColumn: (column) => `「${column}」列を並べ替え`,
      moveColumnDown: (column) => `「${column}」列を下に移動`,
      moveColumnUp: (column) => `「${column}」列を上に移動`,
      densityComfortable: "ゆったり",
      densityCompact: "コンパクト",
      densityDefault: "標準",
      emptyDescription: "検索語句や絞り込み条件を変更してください。",
      emptyTitle: "該当するデータがありません",
      expandAllRows: "すべての行を展開",
      expandRow: "行を展開",
      firstPage: "最初のページ",
      hideColumn: "列を非表示",
      lastVisibleColumn: "データ列は少なくとも1列表示してください。",
      lastPage: "最後のページ",
      loading: "データを読み込み中",
      nextPage: "次のページ",
      noResultsSummary: `全 ${formatNumber(0)} 件`,
      pageNumber: (page) => `${formatNumber(page)} ページ目`,
      paginationLabel: "テーブルのページ送り",
      pinEnd: "末尾に固定",
      pinStart: "先頭に固定",
      previousPage: "前のページ",
      resetView: "表示をリセット",
      resizeColumn: (columnLabel) => `「${columnLabel}」列の幅を調整`,
      rowActions: "行の操作",
      rowActionsFor: (name) => `${name} の操作`,
      rowAction: (action, name) => `${name} を${action}`,
      rowDensity: "行の間隔",
      rowsPerPage: "ページあたりの行数",
      searchLabel: "テーブルを検索",
      searchPlaceholder: "検索…",
      selectAllRows: "すべての行を選択",
      selectAllPageRows: "このページの選択可能な行をすべて選択",
      selectedAcrossPages: (selected, onPage) =>
        `全ページで ${formatNumber(selected)} 件選択中（このページは ${formatNumber(onPage)} 件）`,
      selectRow: "行を選択",
      selectedCount: (selected, total) =>
        `全 ${formatNumber(total)} 件中 ${formatNumber(selected)} 件を選択`,
      showingRange: (start, end, total) =>
        `全 ${formatNumber(total)} 件中 ${formatNumber(start)}～${formatNumber(end)} 件を表示`,
      sortAsc: "昇順に並べ替え",
      sortDesc: "降順に並べ替え",
      toggleColumns: "表示する列",
      visibleColumnsCount: (visible, total) =>
        `${formatNumber(total)} 列中 ${formatNumber(visible)} 列を表示`,
      unpin: "固定を解除",
      viewOptions: "表示設定",
    };
  }

  return {
    actionsColumn: "操作",
    clearFilters: "清除筛选",
    clearSearch: "清除搜索",
    clearSelection: "取消选择",
    clearAllSelection: "清空全部选择",
    clearSort: "清除排序",
    collapseAllRows: "收起所有行",
    collapseRow: "收起行",
    expandNamedRow: (name) => `展开 ${name}`,
    collapseNamedRow: (name) => `折叠 ${name}`,
    customizedView: "已应用自定义视图",
    announceColumnReorder: ({ label, position, total, type }) =>
      `${{ grab: "已选中", move: "正在移动", drop: "已移动", cancel: "已还原" }[type]}「${label}」列，目前位于第 ${formatNumber(position)} 列，共 ${formatNumber(total)} 列。`,
    columnReorderHint: "按空格键选中列，用方向键移动，再按空格键放下。按 Esc 取消。",
    dragColumn: (column) => `拖动「${column}」列`,
    moveColumnDown: (column) => `下移「${column}」列`,
    moveColumnUp: (column) => `上移「${column}」列`,
    densityComfortable: "宽松",
    densityCompact: "紧凑",
    densityDefault: "默认",
    emptyDescription: "试试调整搜索或筛选条件。",
    emptyTitle: "暂无数据",
    expandAllRows: "展开所有行",
    expandRow: "展开行",
    firstPage: "第一页",
    hideColumn: "隐藏此列",
    lastVisibleColumn: "至少保留一列数据。",
    lastPage: "最后一页",
    loading: "正在加载数据",
    nextPage: "下一页",
    noResultsSummary: `共 ${formatNumber(0)} 条记录`,
    pageNumber: (page) => `第 ${formatNumber(page)} 页`,
    paginationLabel: "表格分页",
    pinEnd: "固定到末尾",
    pinStart: "固定到开头",
    previousPage: "上一页",
    resetView: "重置视图",
    resizeColumn: (columnLabel) => `调整「${columnLabel}」列宽`,
    rowActions: "行操作",
    rowActionsFor: (name) => `${name} 的操作`,
    rowAction: (action, name) => `${action} ${name}`,
    rowDensity: "行密度",
    rowsPerPage: "每页条数",
    searchLabel: "搜索表格",
    searchPlaceholder: "搜索…",
    selectAllRows: "全选",
    selectAllPageRows: "全选本页可选行",
    selectedAcrossPages: (selected, onPage) =>
      `共选中 ${formatNumber(selected)} 项，本页 ${formatNumber(onPage)} 项`,
    selectRow: "选择当前行",
    selectedCount: (selected, total) =>
      `已选 ${formatNumber(selected)} 项，共 ${formatNumber(total)} 项`,
    showingRange: (start, end, total) =>
      `显示第 ${formatNumber(start)}–${formatNumber(end)} 条，共 ${formatNumber(total)} 条`,
    sortAsc: "升序排列",
    sortDesc: "降序排列",
    toggleColumns: "显示列",
    visibleColumnsCount: (visible, total) =>
      `${formatNumber(visible)} / ${formatNumber(total)} 列可见`,
    unpin: "取消固定",
    viewOptions: "视图设置",
  };
}

export function createDataTableLabels(locale: DataTableLocale): DataTableLabels {
  return buildDataTableLabels(uiLanguage(locale), locale);
}

export const DATA_TABLE_LABELS: Record<UiLanguage, DataTableLabels> = {
  en: buildDataTableLabels("en", "en-US"),
  ja: buildDataTableLabels("ja", "ja-JP"),
  zh: buildDataTableLabels("zh", "zh-CN"),
};

export const DEFAULT_DATA_TABLE_LABELS = DATA_TABLE_LABELS.zh;
