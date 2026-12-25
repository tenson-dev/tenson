# Issue 追踪约定：GitHub Issues

本仓库的规格说明、路线图与实现工单统一使用 GitHub Issues（`tenson-dev/tenson`）管理。所有读写操作通过 `gh` CLI 完成。

## 常用操作约定

- **创建 Issue**：`gh issue create --title "..." --body "..."`（多行正文使用 heredoc）。
- **查看 Issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列出 Issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需叠加 `--label`、`--milestone` 与 `--state` 过滤。
- **建立父子关系（Sub-issue）**：优先使用 `gh issue create --parent <parent> ...` 或 `gh issue edit <parent> --add-sub-issue <child>`（`gh` 2.94+）。旧版 `gh` 使用 `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（数据库数字 ID，见下方阻塞说明）。若无 Sub-issue 能力，则在子 Issue 正文首行写入 `Part of #<parent>`。
- **阻塞依赖（Blocking）**：使用 GitHub 原生 **issue dependencies**：`gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`（`gh` 2.94+）。旧版 `gh` 使用 `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`，其中 `<blocker-db-id>` 为阻塞 Issue 的数据库数字 ID（通过 `gh api repos/<owner>/<repo>/issues/<n> --jq .id` 获取，不是 `#number` 或 `node_id`）。若原生依赖不可用，回退至子 Issue 正文顶部写入 `Blocked by: #<n>, #<n>`。当全部阻塞 Issue 关闭时解除阻塞。
- **统计未关闭阻塞数**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（仅统计 open 阻塞，为 `0` 表示可开始）；使用 `gh issue view <n> --json blockedBy` 时需过滤 `OPEN` 状态：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论**：`gh issue comment <number> --body "..."`。
- **增删标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关闭 Issue**：先用 `gh issue comment <number> --body "..."` 补充结论说明，再执行 `gh issue close <number>`。

仓库地址由 `git remote -v` 自动推断。若在 Fork 仓内操作，首次创建 Issue 前必须先运行 `gh repo view --json nameWithOwner` 确认目标仓库，严禁误建到非目标上游仓。

## Pull Request 分诊开关

**PRs as a request surface: no.** _（若后续希望将外部社区 PR 纳入 `/triage` 分诊队列，改为 `yes` 即可。）_

当设置为 `yes` 时，外部 PR 复用相同的标签与分诊状态，通过 `gh pr` 系列命令读写：

- **查看 PR**：`gh pr view <number>`、`gh pr view <number> --comments`、`gh pr diff <number>`。
- **列出外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 标签 / 关闭**：`gh pr comment`、`gh pr edit --add-label`/`--remove-label`、`gh pr close`。

GitHub 中 Issue 与 PR 共享同一编号空间，遇到裸编号 `#42` 时先尝试 `gh pr view 42`，不存在再回退 `gh issue view 42`。

## 技能操作映射

- **发布到 Issue 追踪器（publish to the issue tracker）**：在 `tenson-dev/tenson` 创建 GitHub Issue。
- **获取相关工单（fetch the relevant ticket）**：按上方「查看 Issue」命令读取指定编号。

## 探索式路标操作（Wayfinding）

供 `/wayfinder` 使用：**地图（map）** 为一个主 Issue，每个探索工单对应一个**子 Issue（sub-issue）**。

- **地图**：带 `wayfinder:map` 标签的单个 Issue，承载 Notes / Decisions-so-far / Fog 主体（`gh issue create --label wayfinder:map`）。
- **子工单**：作为地图 Issue 的 GitHub sub-issue 挂载，按类型打标 `wayfinder:<type>`（`research` / `prototype` / `grilling` / `task`）；认领时分配给当前执行者。
- **阻塞关系**：见上方「阻塞依赖」。
- **推进前沿（Frontier）**：查询地图下未关闭、无指派人且未关闭阻塞数为 `0` 的 sub-issue（按地图顺序优先）：
  `gh api --paginate repos/<owner>/<repo>/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`
- **认领（Claim）**：`gh issue edit <n> --add-assignee @me`。
- **完结（Resolve）**：评论写入结论（`gh issue comment <n> --body "<answer>"`），关闭该 Issue（`gh issue close <n>`），并在地图 Issue 的 `## Decisions so far` 段落追加上下文指针（摘要 + `#<n>` 链接）。
