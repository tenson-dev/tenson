# Issue 追踪约定：本地 Markdown

本仓库的规格说明与实现工单以本地 Markdown 文件存放在 `.scratch/` 下。

## 文件约定

- 每个特性独占一个目录：`.scratch/<feature-slug>/`
- 规格文档路径：`.scratch/<feature-slug>/spec.md`
- 实现工单按单文件拆分：`.scratch/<feature-slug>/issues/<NN>-<slug>.md`（从 `01` 顺序编号，禁止合并成单个 tickets 文件）
- 设计图与验证截图（可选）：`.scratch/<feature-slug>/design/*` 与 `.scratch/<feature-slug>/evidence/*`
- 私人临时笔记或非正式草稿禁止直接提交到 `.scratch/` 根目录或非约定子路径（架构测试 `tests/architecture/oss-readiness.test.ts` 会拦截未遵循上述正式结构的已跟踪 `.scratch/` 文件）
- 分诊状态记录在每个工单文件顶部的 `Status:` 行（合法角色字符串见 `docs/agents/triage-labels.md`）
- 评论与讨论记录追加到文件底部的 `## Comments` 标题下

## 技能操作映射

- **发布到 Issue 追踪器（publish to the issue tracker）**：在 `.scratch/<feature-slug>/` 下新建对应文件（目录不存在时自动创建）。
- **获取相关工单（fetch the relevant ticket）**：直接读取引用路径下的文件（用户通常会直接给出路径或编号）。

## 探索式路标操作（Wayfinding）

供 `/wayfinder` 使用：**地图（map）** 为主文件，每个工单对应一个**子文件（child）**。

- **地图**：`.scratch/<effort>/map.md`（承载 Notes / Decisions-so-far / Fog 主体）。
- **子工单**：`.scratch/<effort>/issues/NN-<slug>.md`（从 `01` 编号，正文写明问题）；顶部以 `Type:` 标记类型（`research` / `prototype` / `grilling` / `task`），以 `Status:` 标记状态（`claimed` / `resolved`）。
- **阻塞关系**：顶部使用 `Blocked by: NN, NN`；当所列全部文件均为 `resolved` 时解除阻塞。
- **推进前沿（Frontier）**：扫描 `.scratch/<effort>/issues/` 中打开、未阻塞且未认领的文件，按编号最小者优先。
- **认领（Claim）**：开工前将 `Status:` 置为 `claimed` 并保存。
- **完结（Resolve）**：在 `## Answer` 标题下追加结论，将 `Status:` 置为 `resolved`，并向 `map.md` 的 Decisions-so-far 追加上下文指针（摘要 + 链接）。
