# `apps/web` 官网与官方文档编写规范

面向产品评估者、部署运维者与二次开发者的官网及 Fumadocs 文档站规范。

## 内容定位与写作原则

- **以当前态真相组织内容**：按用户任务与系统主题撰写当前行为、配置与扩展方式；将影响技术选型或二次开发的关键取舍直接内化为「核心设计原则」或对应章节说明。
- **隔离内部工程档案**：`docs/adr/` 决策编号、GitHub Issues 过程工单与内部演进过程仅供仓库维护者与 Agent 查阅。公开文档的标题、正文、目录树、表格与锚点不出现 `ADR-XXXX`、`#adr-*` 或内部决策流水表；迭代后的能力只描述最终生效规则。
- **领域术语统一**：遵循根目录 `GLOSSARY.md`（中文正文统一使用「用户」或 **User**，不使用「账号」），与 `tests/docs/navigation.test.ts` 守卫保持一致。
- **架构变更同步文档**：变更架构边界、权限模型、部署拓扑或核心功能行为时，同步更新 `content/docs/` 下对应三语文档。

## 三语结构与站内链接

- **三语对等维护**：默认中文 `content/docs/<slug>.mdx` 与同目录 `<slug>.en-US.mdx`、`<slug>.ja-JP.mdx` 同步增删改；在 `meta.json`、`meta.en-US.json`、`meta.ja-JP.json` 中保持一致的分组与顺序。
- **Frontmatter 完整一致**：每篇文档提供 `title`、`description` 和有效 Lucide `icon`（确保构建零 Unknown icon 警告），三语页面的 `icon` 与可选 `status` 徽章保持一致。
- **语种感知链接与锚点**：站内链接和标题锚点指向同语种路径（中文 `/docs/...`、英文 `/en-US/docs/...`、日文 `/ja-JP/docs/...`）。修改已有文档标题时，同步核对交互组件中的锚点映射（如 `src/components/access-diagram.tsx`）。
- **站点界面词条**：首页、导航与组件文案维护在 `src/i18n/messages.ts` 与 `src/i18n/ui.ts`。

## SEO 与 GEO

- 只有官网与文档的 HTML 页面面向公开索引。保留中文根路径和指向英文对应页的 `hreflang="x-default"`。规范链接、语种链接、站点地图、社交卡片、JSON-LD 与 Markdown 中的站内绝对地址统一使用 `VITE_SITE_URL` 和 `VITE_BASE_PATH`。语言切换和首页全部文档分组的链接必须出现在预渲染 HTML 中。
- 首页和文档分别提供本地化的标题与摘要，并通过共用函数生成 Open Graph 与 Twitter Card 元数据。每种语言在 `public/og/<Locale>.png` 提交一张 1200×630 静态图，更新时同步检查尺寸和替代文本。构建时不生成图片。
- 首页 JSON-LD 包含 `Organization`、`WebSite` 和 `SoftwareApplication`，软件版本取自根目录 `package.json`。文档使用 `TechArticle` 和 `BreadcrumbList`。`dateModified` 与站点地图的 `<lastmod>` 优先使用 frontmatter 的 `lastModified`，其次使用完整 Git 历史中的文件提交时间。没有可靠日期时省略这两个字段。
- 各语言首页声明 `llms.txt`，文档声明对应的 Markdown 副本。根 `/llms.txt` 使用英文摘要和中文目录。各语言索引按文档分组列出单篇 Markdown，互链三语索引与 `llms-full.txt`。导出时清除标题锚点后缀，保留代码示例原文。
- `robots.txt` 声明站点地图，允许 AI 抓取公开内容，排除 `/api/search` 和 `/__tsr/`。在 `public/_headers` 中为这两个内部入口、`.md` 和 `llms*.txt` 保留 `X-Robots-Tag: noindex`，后两者分别使用 `text/markdown` 和 `text/plain`。站点验证只用 DNS TXT，禁止第三方跟踪脚本。
- 首页、项目概览、系统架构、AI 智能体和部署指南的开头先回答用途与适用范围。三语概览同步维护 5 至 6 组常见问答，覆盖技术栈、租户、智能体权限与数据范围、下游扩展和部署。

## 运行与构建边界

- **无内部运行时依赖**：`apps/web` 与 `apps/api`、PostgreSQL、Redis 解耦，静态预渲染可独立构建与部署，并按语种输出 `/api/search`、`/llms.txt`、`/llms-full.txt` 与 `/docs/*.md`。
- **预览外链与静态预览配置**：后台与 API 文档外链通过 `VITE_ADMIN_URL` / `VITE_API_REFERENCE_URL` 覆盖；`package.json` 的 `start` 脚本中 `--config ../../serve.json` 相对 `.output/public` 解析，保持路径不变。

## 验证与完成标准

- **文档文案或单页修改**：对改动文件执行 `pnpm exec oxfmt --check <files>`，并运行 `pnpm --filter @tenson/web test tests/docs/navigation.test.ts` 验证 MDX 编译、站内链接、术语与 `llms.txt` 守卫。
- **新增页面、改导航/组件/三语结构或提交前**：依次运行 `pnpm --filter @tenson/web typecheck`、`pnpm --filter @tenson/web test`、`pnpm --filter @tenson/web build` 与 `pnpm --filter @tenson/web test:build`，确认预渲染页面、搜索索引与所有链接完整无错。
- **SEO/GEO 验证** 在运行 `build` 和 `test:build` 时使用相同的站点地址与路径前缀。涉及 URL 生成时，再用自定义 `VITE_SITE_URL` 和非空 `VITE_BASE_PATH` 重跑这两步，核对 HTML 元数据、结构化数据、静态资源、站点地图、抓取规则、Markdown 和响应头。
