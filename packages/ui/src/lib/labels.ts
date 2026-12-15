"use client";

import { type UiLanguage, uiLanguage, useUiLocale } from "./locale";

const english = {
  filePreview: {
    loading: "Loading preview…",
    error: "Could not preview this file",
    retry: "Retry",
    download: "Download file",
    previous: "Previous file",
    next: "Next file",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    rotate: "Rotate clockwise",
    reset: "Reset view",
    original: "Actual size",
    previousPage: "Previous page",
    nextPage: "Next page",
    search: "Search PDF",
    nextMatch: "Next match",
    previousMatch: "Previous match",
    noMatches: "No matches",
  },
  calendar: {
    previous: "Previous month",
    next: "Next month",
    month: "Month",
    year: "Year",
  },
  datePicker: {
    date: "Date",
    start: "Start date",
    end: "End date",
    choose: "Choose date",
    clear: "Clear date",
    hint: (example: string) => `For example, ${example}`,
  },
  confirm: {
    confirm: "Confirm",
    cancel: "Cancel",
    pending: "Processing...",
  },
  departmentTree: {
    search: "Search departments...",
    expand: "Expand subdepartments",
    collapse: "Collapse subdepartments",
    disabled: "Disabled",
    all: "All departments",
    empty: "No matching departments",
  },
  overlay: {
    close: "Close",
    resize: "Resize",
  },
  form: {
    cancel: "Cancel",
    saving: "Saving...",
    discardChanges: "Discard your unsaved changes and leave?",
  },
  toast: {
    close: "Close notification",
    region: "Notifications",
  },
  state: {
    loading: "Loading",
    pending: "Processing...",
  },
  numberInput: {
    increment: "Increase value",
    decrement: "Decrease value",
  },
  password: {
    toggle: "Show password",
  },
  pagination: {
    navigation: "Pagination",
    previous: "Previous",
    next: "Next",
    goPrevious: "Go to previous page",
    goNext: "Go to next page",
    more: "More pages",
  },
  breadcrumb: {
    navigation: "Breadcrumb",
    more: "More",
  },
  sidebar: {
    navigation: "Sidebar",
    description: "Displays the mobile sidebar.",
    toggle: "Toggle sidebar",
  },
  carousel: {
    description: "Carousel",
    slide: "Slide",
    previous: "Previous slide",
    next: "Next slide",
  },
  questionnaire: { previous: "Previous", skip: "Skip", next: "Next", submit: "Submit" },
  codeBlock: {
    copy: "Copy",
    copied: "Copied",
  },
  messageScroll: { start: "Scroll to start", end: "Scroll to end" },
  list: {
    empty: "No results",
    results: (count: number, formatted: string) =>
      `${formatted} ${count === 1 ? "result" : "results"}`,
    removed: (label: string) => `${label} removed`,
    more: (formatted: string) => `${formatted} more`,
  },
  command: {
    title: "Command palette",
    description: "Search for a command to run...",
    search: "Search commands",
  },
  combobox: {
    remove: "Remove",
    show: "Show options",
    clear: "Clear selection",
  },
};

type UiLabels = typeof english;

const labelsByLanguage: Record<UiLanguage, UiLabels> = {
  en: english,
  ja: {
    filePreview: {
      loading: "プレビューを読み込み中…",
      error: "ファイルをプレビューできません",
      retry: "再試行",
      download: "ファイルをダウンロード",
      previous: "前のファイル",
      next: "次のファイル",
      zoomIn: "拡大",
      zoomOut: "縮小",
      rotate: "右に回転",
      reset: "表示をリセット",
      original: "実際のサイズ",
      previousPage: "前のページ",
      nextPage: "次のページ",
      search: "PDF 内を検索",
      nextMatch: "次の一致",
      previousMatch: "前の一致",
      noMatches: "一致なし",
    },
    calendar: { previous: "前の月", next: "次の月", month: "月", year: "年" },
    datePicker: {
      date: "日付",
      start: "開始日",
      end: "終了日",
      choose: "日付を選択",
      clear: "日付をクリア",
      hint: (example) => `入力例：${example}`,
    },
    confirm: { confirm: "確認", cancel: "キャンセル", pending: "処理中..." },
    departmentTree: {
      search: "部署を検索...",
      expand: "子部署を展開",
      collapse: "子部署を折りたたむ",
      disabled: "無効",
      all: "すべての部署",
      empty: "該当する部署がありません",
    },
    overlay: { close: "閉じる", resize: "サイズを変更" },
    form: {
      cancel: "キャンセル",
      saving: "保存中...",
      discardChanges: "保存されていない変更を破棄して移動しますか？",
    },
    toast: { close: "通知を閉じる", region: "通知" },
    state: { loading: "読み込み中", pending: "処理中..." },
    numberInput: { increment: "値を増やす", decrement: "値を減らす" },
    password: { toggle: "パスワードを表示" },
    pagination: {
      navigation: "ページナビゲーション",
      previous: "前へ",
      next: "次へ",
      goPrevious: "前のページへ",
      goNext: "次のページへ",
      more: "その他のページ",
    },
    breadcrumb: { navigation: "パンくずリスト", more: "その他" },
    sidebar: {
      navigation: "サイドバー",
      description: "モバイル用のサイドバーを表示します。",
      toggle: "サイドバーを切り替える",
    },
    carousel: {
      description: "カルーセル",
      slide: "スライド",
      previous: "前のスライド",
      next: "次のスライド",
    },
    questionnaire: { previous: "前へ", skip: "スキップ", next: "次へ", submit: "送信" },
    codeBlock: { copy: "コピー", copied: "コピーしました" },
    messageScroll: { start: "先頭に移動", end: "末尾に移動" },
    list: {
      empty: "結果がありません",
      results: (_count, formatted) => `${formatted} 件の結果`,
      removed: (label) => `${label} を削除しました`,
      more: (formatted) => `ほか ${formatted} 件`,
    },
    command: {
      title: "コマンドパレット",
      description: "実行するコマンドを検索します。",
      search: "コマンドを検索",
    },
    combobox: { remove: "削除", show: "選択肢を表示", clear: "選択をクリア" },
  },
  zh: {
    filePreview: {
      loading: "正在加载预览…",
      error: "文件预览失败",
      retry: "重试",
      download: "下载文件",
      previous: "上一个文件",
      next: "下一个文件",
      zoomIn: "放大",
      zoomOut: "缩小",
      rotate: "顺时针旋转",
      reset: "重置视图",
      original: "原始大小",
      previousPage: "上一页",
      nextPage: "下一页",
      search: "搜索 PDF",
      nextMatch: "下一个匹配项",
      previousMatch: "上一个匹配项",
      noMatches: "无匹配结果",
    },
    calendar: { previous: "上个月", next: "下个月", month: "月份", year: "年份" },
    datePicker: {
      date: "日期",
      start: "开始日期",
      end: "结束日期",
      choose: "选择日期",
      clear: "清除日期",
      hint: (example) => `例如 ${example}`,
    },
    confirm: { confirm: "确认", cancel: "取消", pending: "处理中..." },
    departmentTree: {
      search: "搜索部门名称...",
      expand: "展开子部门",
      collapse: "折叠子部门",
      disabled: "停用",
      all: "全部部门",
      empty: "未找到匹配部门",
    },
    overlay: { close: "关闭", resize: "调整大小" },
    form: {
      cancel: "取消",
      saving: "保存中...",
      discardChanges: "有未保存的改动。要放弃这些改动并离开吗？",
    },
    toast: { close: "关闭通知", region: "通知" },
    state: { loading: "加载中", pending: "处理中..." },
    numberInput: { increment: "增大数值", decrement: "减小数值" },
    password: { toggle: "显示密码" },
    pagination: {
      navigation: "分页",
      previous: "上一页",
      next: "下一页",
      goPrevious: "前往上一页",
      goNext: "前往下一页",
      more: "更多页面",
    },
    breadcrumb: { navigation: "面包屑导航", more: "更多" },
    sidebar: {
      navigation: "侧边栏",
      description: "显示移动端侧边栏。",
      toggle: "切换侧边栏",
    },
    carousel: {
      description: "轮播",
      slide: "幻灯片",
      previous: "上一张",
      next: "下一张",
    },
    questionnaire: { previous: "上一步", skip: "跳过", next: "下一步", submit: "提交" },
    codeBlock: { copy: "复制", copied: "已复制" },
    messageScroll: { start: "滚动到开头", end: "滚动到底部" },
    list: {
      empty: "没有匹配结果",
      results: (_count, formatted) => `${formatted} 项结果`,
      removed: (label) => `已移除 ${label}`,
      more: (formatted) => `另外 ${formatted} 项`,
    },
    command: { title: "命令面板", description: "搜索要运行的命令...", search: "搜索命令" },
    combobox: { remove: "移除", show: "显示选项", clear: "清空选择" },
  },
};

export interface UiLabelProps<Group extends keyof UiLabels> {
  locale?: string;
  labels?: Partial<UiLabels[Group]>;
}

export function useUiLabels<Group extends keyof UiLabels>(
  group: Group,
  { locale, labels }: UiLabelProps<Group>,
): UiLabels[Group] {
  const defaults = labelsByLanguage[uiLanguage(useUiLocale(locale))][group];
  return labels ? { ...defaults, ...labels } : defaults;
}
