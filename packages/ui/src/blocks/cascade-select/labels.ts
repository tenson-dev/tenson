import { uiLanguage, type UiLanguage } from "../../lib/locale";
import type { CascadeSelectLabels, CascadeSelectMode } from "./types";

/** Name of the root level. Hoisted so the root announcement can reuse it. */
const ROOT_LEVEL = "Top level";

/** Hoisted for the same reason: several defaults end in an item count. */
const itemCount = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;

/**
 * English defaults. Every string the primitive can render lives here, so a
 * consumer can translate the whole surface by passing `labels`.
 */
export const CASCADE_SELECT_LABELS: CascadeSelectLabels = {
  // Deliberately NOT lowercased. `toLowerCase()` is locale-hostile - it maps
  // Turkish "İ" to a two-code-point sequence and German "İstanbul" style
  // proper nouns lose their casing - and a label is already written the way
  // its author wants it read.
  search: (parentLabel) => (parentLabel ? `Search ${parentLabel}...` : "Search..."),
  back: "Back",
  loading: "Loading...",
  loadingMore: "Loading more...",
  loadMore: "Load more",
  error: "Could not load items.",
  retry: "Retry",
  empty: "No results found.",
  selectedCount: (count) => `${count} selected`,
  breadcrumbLabel: "Breadcrumb",
  chipsLabel: "Selected items",
  removeChip: (label) => `Remove ${label}`,
  pathSeparator: "/",
  rootLevel: ROOT_LEVEL,
  itemCount,
  branchAffordance: "submenu",
  selectedState: "selected",
  partiallySelectedState: "partially selected",
  columnsLabel: "Levels",
  actionsLabel: "Actions",
  submenuAffordance: "opens a menu",
  panelLabel: "Options",
  keyboardHint: (mode: CascadeSelectMode, dir: "ltr" | "rtl") => {
    // "Deeper" is the direction the text runs, so the level keys mirror in
    // RTL and the hint has to name the mirrored pair there - an LTR-worded
    // hint would teach exactly the wrong keys.
    const open = dir === "rtl" ? "Left" : "Right";
    const back = dir === "rtl" ? "Right" : "Left";
    if (mode === "tree") {
      return `Use the ${open} Arrow key to expand and the ${back} Arrow key to collapse.`;
    }
    if (mode === "columns") {
      return `Use the ${open} Arrow key to open the next column and the ${back} Arrow key to go back.`;
    }
    return `Use the ${open} Arrow key to open a branch and the ${back} Arrow key to go back.`;
  },
  rootAnnouncement: (count) => `${ROOT_LEVEL}, ${itemCount(count)}`,
  expandedAnnouncement: (label, count) => `${label} expanded, ${itemCount(count)}`,
  collapsedAnnouncement: (label) => `${label} collapsed`,
  levelAnnouncement: (parentLabel, depth, count) =>
    `${parentLabel}, level ${depth}, ${itemCount(count)}`,
  resultsAnnouncement: (count) => (count === 1 ? "1 result" : `${count} results`),
  maxReachedAnnouncement: (max) => `Selection limit of ${max} reached`,
  cascadeAnnouncement: (label, count, selecting) =>
    `${label} ${selecting ? "selected" : "deselected"}, ${itemCount(count)} followed`,
  searchingAnnouncement: "Searching...",
};

/**
 * Shallow-merges consumer overrides over the defaults, so `labels` can carry a
 * single key without restating the rest.
 */
const labelsByLanguage: Record<UiLanguage, CascadeSelectLabels> = {
  en: CASCADE_SELECT_LABELS,
  zh: {
    search: (parent) => (parent ? `搜索${parent}…` : "搜索…"),
    back: "返回上一级",
    loading: "加载中…",
    loadingMore: "正在加载更多…",
    loadMore: "加载更多",
    error: "选项加载失败",
    retry: "重试",
    empty: "未找到匹配选项",
    selectedCount: (count) => `已选 ${count} 项`,
    breadcrumbLabel: "当前路径",
    chipsLabel: "已选选项",
    removeChip: (label) => `移除${label}`,
    pathSeparator: "/",
    rootLevel: "顶层选项",
    itemCount: (count) => `${count} 个选项`,
    branchAffordance: "含子级选项",
    selectedState: "已选中",
    partiallySelectedState: "部分选中",
    columnsLabel: "选项层级",
    actionsLabel: "操作",
    submenuAffordance: "打开菜单",
    panelLabel: "选项",
    keyboardHint: (mode, dir) => {
      const [forward, back] = dir === "rtl" ? ["←", "→"] : ["→", "←"];
      return mode === "tree"
        ? `按 ${forward} 展开，按 ${back} 折叠。`
        : `按 ${forward} 打开下一级，按 ${back} 返回上一级。`;
    },
    rootAnnouncement: (count) => `顶层选项，共 ${count} 项`,
    expandedAnnouncement: (label, count) => `已展开${label}，共 ${count} 项`,
    collapsedAnnouncement: (label) => `已折叠${label}`,
    levelAnnouncement: (label, depth, count) => `${label}，第 ${depth} 级，共 ${count} 项`,
    resultsAnnouncement: (count) => `${count} 条搜索结果`,
    maxReachedAnnouncement: (max) => `最多可选 ${max} 项`,
    cascadeAnnouncement: (label, count, selecting) =>
      `${selecting ? "已选择" : "已取消选择"}${label}及关联的 ${count} 项`,
    searchingAnnouncement: "搜索中…",
  },
  ja: {
    search: (parent) => (parent ? `${parent}を検索…` : "検索…"),
    back: "上の階層へ戻る",
    loading: "読み込み中…",
    loadingMore: "追加の項目を読み込み中…",
    loadMore: "もっと読み込む",
    error: "選択肢を読み込めませんでした",
    retry: "再試行",
    empty: "一致する選択肢がありません",
    selectedCount: (count) => `${count} 件選択済み`,
    breadcrumbLabel: "現在のパス",
    chipsLabel: "選択済みの項目",
    removeChip: (label) => `${label}を削除`,
    pathSeparator: "/",
    rootLevel: "最上位の選択肢",
    itemCount: (count) => `${count} 件`,
    branchAffordance: "下位の選択肢あり",
    selectedState: "選択済み",
    partiallySelectedState: "一部選択済み",
    columnsLabel: "選択肢の階層",
    actionsLabel: "操作",
    submenuAffordance: "メニューを開く",
    panelLabel: "選択肢",
    keyboardHint: (mode, dir) => {
      const [forward, back] = dir === "rtl" ? ["←", "→"] : ["→", "←"];
      return mode === "tree"
        ? `${forward} キーで展開し、${back} キーで折りたたみます。`
        : `${forward} キーで次の階層を開き、${back} キーで戻ります。`;
    },
    rootAnnouncement: (count) => `最上位の選択肢、${count} 件`,
    expandedAnnouncement: (label, count) => `${label}を展開、${count} 件`,
    collapsedAnnouncement: (label) => `${label}を折りたたみました`,
    levelAnnouncement: (label, depth, count) => `${label}、階層 ${depth}、${count} 件`,
    resultsAnnouncement: (count) => `検索結果 ${count} 件`,
    maxReachedAnnouncement: (max) => `選択できるのは ${max} 件までです`,
    cascadeAnnouncement: (label, count, selecting) =>
      `${label}と関連する ${count} 件を${selecting ? "選択しました" : "選択解除しました"}`,
    searchingAnnouncement: "検索中…",
  },
};

export function resolveCascadeSelectLabels(
  locale: string,
  labels?: Partial<CascadeSelectLabels>,
): CascadeSelectLabels {
  const defaults = labelsByLanguage[uiLanguage(locale)];
  return labels ? { ...defaults, ...labels } : defaults;
}

/** Resolves the search placeholder, which may be a string or a function. */
export function resolveCascadeSelectSearchLabel(
  labels: CascadeSelectLabels,
  parentLabel?: string,
): string {
  return typeof labels.search === "function" ? labels.search(parentLabel) : labels.search;
}
