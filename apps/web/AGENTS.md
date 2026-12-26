# `apps/web` 官网与官方文档编写规范

## 读者与内容边界

主要读者是下游开发者和自托管运维人员。技术评估者可以通过概览、架构和关键约束判断项目是否适用。

- 从读者要完成的任务出发，先说明适用范围、前提和可观察结果。发布前对照当前源码、配置模板和实际导出核实命令、路径、权限及默认值。
- 公开文档只描述当前行为和扩展方式。省略 SaaS 后台逐次点击教程、人工验收脚本、私有 Redis 键模板、内部队列和类名。贡献者的 CI 流程和测试细节放在根目录 `CONTRIBUTING.md`。
- 决策档案和工单只供维护者查阅。标题、正文、目录树、表格和锚点中不出现 `ADR-XXXX`、`#adr-*`、规格编号和内部演进流水。
- 架构边界、权限模型、部署拓扑或核心行为有变时，同步更新相关三语文档。

## 信息架构

第一阶段保留每种语言的 31 个页面及现有 URL。第二阶段目标为每种语言 29 页，按任务分六组，最多两级（分组目录和页面）。快速上手留在文档根目录。

| 分组                                      | 相对 `content/docs/` 的位置 | 读者任务                           |
| ----------------------------------------- | --------------------------- | ---------------------------------- |
| 快速上手（Getting Started）               | 根目录                      | 了解项目、启动本地环境、理解架构   |
| 核心平台（Core Platform）                 | `platform/`                 | 理解身份、权限、数据范围与平台能力 |
| AI 智能体（AI Agent）                     | `ai-agent/`                 | 配置模型、工具、知识库与治理规则   |
| 开发指南（Developer Guides）              | `guides/`                   | 扩展业务模块，接入前后端能力       |
| 自托管与运维（Self-Hosting & Operations） | `deployment/`               | 部署、观测、升级和恢复             |
| 参考（Reference）                         | `reference/`                | 查阅接口契约与配置项               |

迁移时为三语旧地址在 `public/_redirects` 中逐一声明到对应新地址的永久重定向。同步更新站内链接、锚点、导航、搜索和 Markdown 索引，并验证旧地址的落点。

## 页面类型与可读性

每页围绕一个主题，通常控制在 60–120 行。段落以四五行为限，环境变量、权限、界面操作和数值限制分别组织，便于扫读。

| 类型                            | 组织顺序                                                       |
| ------------------------------- | -------------------------------------------------------------- |
| 概览（Overview，`index`）       | 定位、按任务分流、技术栈、目录、产品预览、常见问题和下一步     |
| 概念与指南（Concept / Guide）   | 先解释规则如何影响结果，再给流程、边界、最小代码示例与相关主题 |
| 操作指南（Operations / How-To） | 前提、按顺序执行的命令、关键警告、验证方法和恢复入口           |
| 参考（Reference）               | 按查找任务分组，列出名称、类型、必填条件、默认值和限制         |

- 用 `<Steps>` 表达有先后依赖的步骤，用 `<Tabs>` 区分可选环境或流程。把 `<Callout>` 放在受约束的操作附近，关键警告不可折叠。
- 用 `<Cards>` 引导下一步，避免重复侧栏。用 `<Accordions>` 收纳补充问答和细节，概览问答保留可检索的标题和独立答案。
- 用 `<Files>` 展示目录树，用 `<TypeTable>` 展示结构化配置或 API 属性。省略与任务无关的字段。
- 用 `<ImageZoom>` 展示能解释行为的精选截图，图片放在 `public/docs/`，引用 `/docs/文件名`，提供替代文本和图注。组件统一处理站点前缀。
- 遵循 Swiss Editorial 风格，沿用 `--doc-line`、`--doc-surface`、`--doc-accent`。检查浅色、深色、窄屏、键盘焦点和静态 HTML。代码保持可直接复制，面包屑仅展示文档入口与分组。
- v0.1.0 基线页省略 `status`。仅后续发布中真正新增或更新的能力使用 `new` 或 `updated`，实验性和弃用状态分别用 `beta` 和 `deprecated`。

## 中文术语

以根目录 `GLOSSARY.md` 为准。中文句子直接使用下表中的中文名称，避免反复插入加粗的 `**User**`、`**Session**`。只在首次引入专门概念或通用缩写时括注英文，如数据范围（Data Scope）、基于角色的访问控制（RBAC）、SSO、OIDC、SSE、MCP。代码标识符保留原文。

| 中文         | English                | 中文       | English          |
| ------------ | ---------------------- | ---------- | ---------------- |
| 用户         | User                   | 会话       | Session          |
| 部门         | Department             | 角色       | Role             |
| 权限         | Permission             | 数据范围   | Data Scope       |
| 权限快照     | Authorization Snapshot | 模拟登录   | Impersonation    |
| 数据字典     | Dictionary             | 系统设置   | System Setting   |
| 系统参数     | System Config          | 审计日志   | Audit Log        |
| 登录日志     | Login Log              | 定时任务   | Scheduled Job    |
| 出站 Webhook | Outbound Webhook       | 智能体定义 | Agent Definition |
| 知识库       | Knowledge Base         | 智能体技能 | Agent Skill      |
| MCP 工具源   | MCP Tool Source        | 个人记忆   | Agent Memory     |
| 代码沙箱     | Code Sandbox           | AI 计量    | AI Metering      |

禁止用「账号」指代用户，禁止用「代入会话」「代操作」指代模拟登录。术语守卫见 `tests/docs/navigation.test.ts`。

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
