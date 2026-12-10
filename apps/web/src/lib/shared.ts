import type { Translations } from "fumadocs-ui/i18n";

export const appName = "TanStack Admin";
export const appDescription =
  "企业级 RBAC 后台管理平台官网与技术文档站：PostgreSQL ltree 组织树、五级 Data Scope、原生 Cookie Session 与 Argon2id与 OpenAPI 3.1 静态契约。";
export const docsRoute = "/docs";
export const localAdminUrl =
  (import.meta.env.VITE_ADMIN_URL as string | undefined)?.trim() || "http://localhost:3000";
export const localApiReferenceUrl =
  (import.meta.env.VITE_API_REFERENCE_URL as string | undefined)?.trim() ||
  "http://localhost:3001/reference";

export const zhCnTranslations: Partial<Translations> = {
  displayName: "简体中文",
  "Search(search trigger)": "搜索文档",
  "Search(search dialog)": "搜索文档...",
  "Open Search(search trigger)(aria-label)": "打开搜索",
  "Close Search(search dialog)(aria-label)": "关闭搜索",
  "No results found(search dialog)": "未找到匹配文档",
  "Search failed(search dialog)": "搜索失败，请稍后重试",
  "Search failed, showing results for {query}(search dialog)": "搜索失败，当前显示 {query} 的结果",
  "On this page(table of contents)": "本页目录",
  "Table of Contents(inline table of contents)": "本页目录",
  "No Headings(table of contents)": "暂无目录",
  "Previous Page(pagination)": "上一页",
  "Next Page(pagination)": "下一页",
  "Copy Markdown(page actions)": "复制 Markdown",
  "Copied Markdown(page actions)": "已复制 Markdown",
  "View as Markdown(page actions)": "查看 Markdown 原文",
  "Open(page actions)": "更多方式",
  "Open in ChatGPT(page actions)": "在 ChatGPT 中打开",
  "Open in Claude(page actions)": "在 Claude 中打开",
  "Open in Cursor(page actions)": "在 Cursor 中打开",
  "Open in GitHub(page actions)": "在 GitHub 中打开",
  "Open in Scira AI(page actions)": "在 Scira AI 中打开",
  "Read {url}, I want to ask questions about it.(page actions)":
    "请阅读 {url}，我想基于该文档内容提问。",
  "Copy Text(code block)(aria-label)": "复制代码",
  "Copied Text(code block)(aria-label)": "已复制代码",
  "Copy Link(accordion)(aria-label)": "复制链接",
  "Copied Link(accordion)(aria-label)": "已复制链接",
  "Copy Anchor Link(heading anchor)(aria-label)": "复制标题锚点",
  "Copied Anchor Link(heading anchor)(aria-label)": "已复制标题锚点",
  "Page Not Found(404 not found page)": "页面不存在",
  "The page you are looking for might have been removed, had its name changed, or is temporarily unavailable.(404 not found page)":
    "你访问的页面可能已被移除、重命名或暂时不可用。",
  "Back to Home(404 not found page)": "返回首页",
  "Skip to Content(skip link)": "跳至正文",
  "Toggle Theme(theme switcher)(aria-label)": "切换主题",
  "Theme(site menu)": "主题",
  "Light(theme switcher)(aria-label)": "浅色",
  "Dark(theme switcher)(aria-label)": "深色",
  "System(theme switcher)(aria-label)": "跟随系统",
  "Open Sidebar(aria-label)": "展开侧边栏",
  "Open Sidebar(sidebar)(aria-label)": "展开侧边栏",
  "Close Sidebar(aria-label)": "收起侧边栏",
  "Close Sidebar(sidebar)(aria-label)": "收起侧边栏",
  "Collapse Sidebar(sidebar)(aria-label)": "折叠侧边栏",
  "Hide Sidebar(sidebar)": "隐藏侧边栏",
  "Show Sidebar(sidebar)": "显示侧边栏",
  "Toggle Menu(home layout header)(aria-label)": "切换菜单",
  "Last updated on(page footer)": "最后更新于",
  "Edit on GitHub(edit page)": "在 GitHub 上编辑",
  "Choose a language(language switcher)": "选择语言",
  "Language(language switcher)": "语言",
  "Close Banner(banner)(aria-label)": "关闭横幅",
  "Options(aria-label)": "选项",
  "Prop(type table)": "属性",
  "Type(type table)": "类型",
  "Default(type table)": "默认值",
  "Parameters(type table)": "参数",
  "Returns(type table)": "返回值",
};
