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

## 运行与构建边界

- **无内部运行时依赖**：`apps/web` 与 `apps/api`、PostgreSQL、Redis 解耦，静态预渲染可独立构建与部署，并按语种输出 `/api/search`、`/llms.txt`、`/llms-full.txt` 与 `/docs/*.md`。
- **预览外链与静态预览配置**：后台与 API 文档外链通过 `VITE_ADMIN_URL` / `VITE_API_REFERENCE_URL` 覆盖；`package.json` 的 `start` 脚本中 `--config ../../serve.json` 相对 `.output/public` 解析，保持路径不变。

## 验证与完成标准

- **文档文案或单页修改**：对改动文件执行 `pnpm exec oxfmt --check <files>`，并运行 `pnpm --filter @tenson/web test tests/docs/navigation.test.ts` 验证 MDX 编译、站内链接、术语与 `llms.txt` 守卫。
- **新增页面、改导航/组件/三语结构或提交前**：依次运行 `pnpm --filter @tenson/web typecheck`、`pnpm --filter @tenson/web test`、`pnpm --filter @tenson/web build` 与 `pnpm --filter @tenson/web test:build`，确认预渲染页面、搜索索引与所有链接完整无错。
