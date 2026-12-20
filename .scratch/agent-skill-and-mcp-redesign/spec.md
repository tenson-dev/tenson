# Agent 工具箱：Skill 技能包目录、MCP 协议完备化与隔离代码沙箱

Status: ready-for-agent
Related ADRs: ADR-0005, ADR-0008, ADR-0009, ADR-0020, ADR-0024

> _与既有决策的衔接说明：本规格延续 ADR-0024 中“宿主机禁止 `stdio` MCP、全部外部网络请求走 SSRF 防护、凭据采用 ADR-0020 记录级 AAD 加密且永不明文回显、操作严格受 **Authorization Snapshot** 与 **Impersonation** 门禁约束”的全部安全红线，同时将 **Agent Skill**、**MCP Tool Source** 与隔离代码沙箱整合为统一演进的 Agent 工具箱（原 P2 规划中的隔离代码沙箱、MCP `Resources` / `Prompts` / Per-User OAuth 2.1 及 Skill/MCP 标准化导入导出已整体迁入本规格，避免重复建设）。_

## Problem Statement

当前后台对 **Agent Skill**、**MCP Tool Source** 与代码执行能力的配置与治理存在四类核心短板，制约平台成为真正可用且贴近行业习惯的企业级 Agent 工具箱：

1. **Agent Skill 强迫管理员在狭小弹窗里从零手写规范，与行业生态完全脱节**：
   - 行业内通用的 **Agent Skill** 是符合 Agent Skills 开放标准的完整技能包（`SKILL.md` Frontmatter 与正文，以及可选的 `references/`、`assets/`、`scripts/` 目录），通常由研发或工程团队在本地沉淀后打包上传，或直接通过 GitHub / GitLab / ClawHub / SkillHub.cn / `skills.sh` 等公开源引入。
   - 当前后台却将 **Agent Skill** 做成了居中弹窗里的传统表单，要求管理员把一份规范拆成标识、显示名称、简介和 8 行纯文本框手工录入，既无法上传 `.zip` 或 `SKILL.md`，也无法从外部源一键导入或导出复用，更无法保留 `references/`、`assets/` 与脚本文件。
   - 运行时仅读取标识与触发描述，管理端单独维护的展示名与运行时语义割裂；内置技能 `dept-audit-export` 在管理列表中完全不可见，却在撞名时报错。
2. **MCP Tool Source 创建与启用被拆成三段割裂流程，且协议与授权能力不完备**：
   - 新增一个可用的 **MCP Tool Source** 需要先后经历三次跳转：先在居中弹窗填完连接信息并强制以停用状态落库 → 关闭弹窗回到列表再点开工具发现抽屉手动触发测试并保存白名单 → 保存后仍保持停用，必须再次打开编辑弹窗切换为启用。
   - 缺少“粘贴标准 `mcpServers` JSON 自动解析回填”与脱敏清单导出；认证请求头默认为空行，管理员必须手敲 `Authorization` 与不可明文核对的 `Bearer ` 前缀，半填写行会被静默丢弃；超时时间要求按毫秒心算。
   - 协议层面仅支持 `Tools` 与静态请求头，无法消费远端 MCP 暴露的 `Resources` 与 `Prompts`，也不支持对接需要每用户 OAuth 2.1 授权的第三方 SaaS MCP 服务。
3. **多智能体装配黑盒化、信息架构与新模块不统一**：
   - 平台已经支持多个 **Agent Definition**，但 **Agent Skill** 与 **MCP Tool Source** 的创建与编辑界面均硬编码默认绑定到 `copilot`，既不可见也不可选；低频的细粒度 **Permission** 树默认完整展开占据近半弹窗高度；列表页仍为传统表格且缺少快捷启停开关。
4. **隔离代码沙箱长期空置，既缺少数据分析执行环境，也让脚本型 Skill 无法真正运行**：
   - 面对表格深度清洗、统计计算、动态图表绘制或格式转换任务，以及包含 `scripts/` 的社区 **Agent Skill**，纯文本模型无法安全执行代码并产出可下载的受管 **File**。

## Solution

参考 WeKnora 的生态导入、两步抽屉与工具箱心智，结合本平台既有的轻重分层架构、企业级 RBAC 治理、记录级字段加密与多智能体定义体系，分三阶段构建完整的 Agent 工具箱：

1. **阶段一 — Agent Skill 技能包目录与三层渐进式运行时**：
   - **完整技能包数据底座**：清空旧的手工技能记录，将数据库中的 **Agent Skill** 升级为标准化技能包目录，在 PostgreSQL 中完整保存原始文件树（`SKILL.md`、`references/`、`assets/`、`scripts/` 等）及内容摘要哈希（SHA-256）、版本号与来源信息，不强依赖外部对象存储或预先部署沙箱。
   - **轻重分离的三层渐进式能力**：接入 `@tanstack/ai-skills` 的完整 `SkillSource` 契约——Tier 1 目录按 **Agent Definition** 与 **Permission** 过滤、Tier 2 按需加载 `SKILL.md` 正文、Tier 3a 按需只读读取 `references/` 与 `assets/`、Tier 3b 宣告 `scripts/` 清单（沙箱接入前标记 `no-runtime`，绝不在宿主机执行）。文档型与带参考资料的技能零沙箱即可立即生效。
   - **去手写化的卡片控制台、两步导入抽屉与只读文件浏览器**：移除手写 Markdown 创建弹窗，列表改为卡片网格（支持状态筛选、搜索、快捷启停、内置只读技能展示与关联智能体展示）；新增入口为两步右侧抽屉（Step 1 支持单一智能源地址拉取或本地 `.zip` / `SKILL.md` 拖拽上传；Step 2 展示解析卡片与文件清单并装配 **Agent Definition**、启停与折叠高级 **Permission** 门槛）；已安装技能提供只读文件树预览抽屉、独立治理抽屉、来源一键同步更新与 `.zip` 标准化导出，同时保留程序化标准接口作为未来智能体创建技能的接缝。

2. **阶段二 — MCP Tool Source 一体化控制台与协议完备化**：
   - **卡片网格与两步一体化右侧抽屉**：将连接配置与工具发现审批合并为单一两步抽屉，列表升级为带快捷启停与“点击工具数直达第二步”的卡片网格。
   - **结构化认证、JSON 导入与脱敏导出**：第一步支持折叠式“粘贴标准 `mcpServers` JSON 导入”（自动识别协议与认证头并明确拦截 `stdio`）、关联 **Agent Definition**、结构化认证方式（`none` / `header` / `oauth2`）、独立的非机密自定义请求头（半填行显式报错），以及折叠的秒级超时与 **Permission** 门槛；支持导出自动剔除全部密钥的脱敏 JSON 清单。
   - **完整 MCP 协议与 Per-User OAuth 2.1**：第一步保存后留在抽屉自动进入第二步并触发连接测试，分标签审核远端 `Tools`（启停与只读/写入审批）、`Resources`（只读数据挂载）与 `Prompts`（结构化模板接入 `/` 菜单）；为 `oauth2` 模式提供每用户独立 OAuth 2.1（PKCE + state + 自动刷新 + 个人中心查看/撤销），按 `userId + serverId` 记录级 AAD 加密隔离存储个人令牌。

3. **阶段三 — 隔离代码沙箱与脚本型 Agent Skill 闭环**：
   - **单一 `SandboxRunner` 执行边界与受管文件产物闭环**：落地 `@tenson/agent/code-mode` 的隔离代码执行器（支持受控远端沙箱与自托管隔离容器网关，严禁宿主机直接执行代码），强制 CPU/内存/磁盘/超时/输出上限与默认断网策略；仅挂载当前 **User** 有权访问的本会话附件，产物经白名单与扫描校验后进入平台受管 **File** 管线并在对话与 `/agent/runs` 中可追溯。
   - **Agent Skill 脚本沙箱执行桥接**：将阶段一完整归档的 `agent_skill_files` 只读挂载进隔离沙箱，在双重权限门禁（管理员启用沙箱 + **Agent Definition** 开启代码模式 + **User** 持有执行 **Permission** 与技能全部 `requiredPermissions`）下把 `@tanstack/ai-skills` 的 `listScripts` 升级为受控可执行，实现文档型与脚本型 **Agent Skill** 的无缝统一闭环。

## User Stories

### 阶段一：Agent Skill 技能包目录与治理

1. 作为具备 **Agent Skill** 查看 **Permission** 的管理员，我希望在技能管理页以卡片网格浏览所有可用的 **Agent Skill**（包括只读内置技能与工作区导入技能），直观看到名称、标识、版本、来源类型、简介、关联的 **Agent Definition**、是否包含脚本以及启停状态，以便快速掌握平台技能资产全貌。
2. 作为管理员，我希望在技能管理页通过状态标签页（全部 / 已启用 / 已停用）与关键词搜索快速定位目标 **Agent Skill**，以便高效检索。
3. 作为具备 **Agent Skill** 更新 **Permission** 的管理员，我希望直接在技能卡片上通过开关切换自定义技能的启用或停用状态（内置只读技能不可切换），以便无需进入抽屉即可快速上下线。
4. 作为具备 **Agent Skill** 创建 **Permission** 的管理员，我希望点击“新增技能”打开两步右侧抽屉，在第一步通过拖拽或选择本地 `.zip` 技能包或单个 `SKILL.md` 文件完成导入，以便直接复用本地调试好的技能资产。
5. 作为具备 **Agent Skill** 创建 **Permission** 的管理员，我希望在新增抽屉第一步的单一源地址输入框中粘贴公开技能标识或链接（ClawHub、SkillHub.cn、`skills.sh`、GitHub、GitLab 仓库或子目录链接、以及 `.zip` 或 `SKILL.md` 直链），由系统安全拉取并自动解析元数据与全部文件，以便零手动搬运地接入社区生态技能。
6. 作为管理员，当我粘贴含糊或不受支持的源地址（如裸斜杠歧义路径、非 HTTP/HTTPS 协议或指向私网地址的链接）时，我希望系统返回清晰、本地化的错误原因，以便快速修正输入而不触碰安全边界。
7. 作为管理员，当上传或拉取的技能包存在路径穿越、超出体积或文件数上限、缺少合法 `SKILL.md`、Frontmatter 不符合规范或试图覆盖内置保留标识 `dept-audit-export` 时，我希望系统明确拒绝并指出具体问题，以便保障目录数据完整性与系统安全。
8. 作为管理员，在第一步成功导入并解析技能包后，我希望抽屉自动进入第二步展示解析出的技能预览卡片（名称、标识、版本、触发描述、文件总数与是否含 `scripts/` 提示），并直接勾选挂载的 **Agent Definition**、决定是否立即启用以及按需展开折叠的 `requiredPermissions` 进行装配，以便一次完成导入与治理。
9. 作为管理员，如果我在导入第二步中途关闭抽屉或选择暂不启用，我希望刚刚导入的技能包安全保留在目录中且处于停用状态，以便稍后继续配置而不必重新下载或上传。
10. 作为具备 **Agent Skill** 查看 **Permission** 的管理员，我希望点击任意技能卡片（含内置技能）的文件浏览入口，在右侧抽屉中以只读文件树查看 `SKILL.md`、`references/`、`assets/` 与 `scripts/` 下的全部文件内容（二进制文件提示不可预览，脚本文件在未启用沙箱时提示待沙箱执行），以便全面审计技能内容。
11. 作为具备 **Agent Skill** 更新 **Permission** 的管理员，我希望打开已安装技能的治理配置抽屉随时调整挂载的 **Agent Definition**、启停状态与折叠的 `requiredPermissions`，并在远程导入技能上手动触发“从来源同步更新”（刷新技能包并保留原有治理配置），以便安全维护技能版本。
12. 作为具备 **Agent Skill** 查看 **Permission** 的管理员，我希望将任意已安装的 **Agent Skill**（含内置技能）一键导出为标准 `.zip` 技能包，以便跨环境迁移或在外部工具中复用。
13. 作为具备 **Agent Skill** 删除 **Permission** 的管理员，我希望在二次确认后删除自定义 **Agent Skill** 并级联清理全部关联文件，以便不留残留数据。
14. 作为普通对话 **User**，当当前 **Agent Definition** 挂载了包含 `references/` 或 `assets/` 的已启用 **Agent Skill** 且我具备其全部 `requiredPermissions` 时，我希望智能体激活技能后能按需只读读取附属参考文档，而不会将全部文档一次性塞入上下文。
15. 作为安全管理员，我希望无论在导入、治理修改还是同步更新 **Agent Skill** 时，系统都严格校验 `requiredPermissions` 不越出操作者 **Authorization Snapshot**、阻断 **Impersonation** 会话，并在 **Audit Log** 中记录不含正文内容的结构化差异。

### 阶段二：MCP Tool Source 一体化控制台与协议完备化

16. 作为具备 **MCP Tool Source** 查看 **Permission** 的管理员，我希望在 MCP 管理页以卡片网格浏览所有远程 **MCP Tool Source**，直接看到名称、标识、传输协议、简介、已启用与总工具数、最近连接测试状态、认证方式摘要、挂载的 **Agent Definition** 与快捷启停开关，并支持按状态、协议与关键词筛选。
17. 作为具备 **MCP Tool Source** 创建 **Permission** 的管理员，我希望在单一两步右侧抽屉中完成全部配置，消除弹窗与抽屉间的三段跳转。
18. 作为管理员，我希望在 MCP 配置第一步顶部展开“从 JSON 导入”，粘贴标准 `{ "mcpServers": { ... } }` 或单条服务 JSON，由前端自动解析并回填名称、远程地址、传输协议、结构化认证信息及非机密自定义请求头，并在检测到本地 `stdio`（`command`）时给出明确拒绝提示。
19. 作为管理员，我希望一键导出脱敏的 **MCP Tool Source** JSON 清单（自动剔除所有加密认证凭据与 OAuth 客户端密钥），以便在多环境间安全迁移配置。
20. 作为管理员，我希望在 MCP 配置第一步以分段控件选择认证方式（无认证 / 凭证请求头 / OAuth 2.1），结构化填写请求头名与密钥值（支持显隐切换与 `Bearer ` 引导，编辑态独立保留、替换或清空已保存凭据而不回显明文），并在独立区域维护非机密自定义请求头且对半填写行明确报错而非静默丢弃。
21. 作为管理员，我希望在 MCP 配置第一步直接勾选挂载的 **Agent Definition**、切换启用状态，并将以秒为单位的超时时间与细粒度 `requiredPermissions` 收入默认折叠的高级设置区。
22. 作为管理员，在第一步点击“保存并下一步”后，我希望抽屉不关闭并自动切换到第二步发起连接测试与能力发现，分标签展示并逐项审批远端暴露的 `Tools`（启用开关、只读 / 写入需审批、参数 Schema 预览）、`Resources`（只读挂载白名单）与 `Prompts`（模板白名单），并支持从卡片上的工具数徽章直达第二步。
23. 作为对话 **User**，当已授权的 **MCP Tool Source** 暴露了已批准的 `Resources` 与 `Prompts` 时，我希望智能体能够按需只读读取外部资源，且我可以在对话 `/` 快捷菜单中调用经服务端二次鉴权的 MCP `Prompts` 模板。
24. 作为对接第三方 SaaS MCP 服务的 **User**，当某 **MCP Tool Source** 配置为 `oauth2` 模式且我尚未授权或授权已失效时，我希望在个人中心或对话引导入口完成个人最小权限 OAuth 2.1 授权（系统按用户隔离加密存储并自动刷新令牌），并可随时查看授权状态或一键撤销；**Impersonation** **Session** 严禁使用、发起或撤销目标 **User** 的个人令牌。
25. 作为安全管理员，我希望升级后的 **MCP Tool Source** 全程严守宿主机零 `stdio` 红线、DNS-pinning SSRF 防护、记录级 AAD 加密与密钥轮换、报错日志凭据清洗、**Authorization Snapshot** 反越权、**Impersonation** 阻断与合规 **Audit Log**。

### 阶段三：隔离代码沙箱与脚本型 Agent Skill 闭环

26. 作为拥有数据分析需求与对应沙箱 **Permission** 的 **User**，当我向开启代码模式的 **Agent Definition** 上传 CSV/Excel 或要求进行复杂统计计算与图表绘制时，我希望智能体能在隔离沙箱中执行脚本，并将生成的图表或文件经受管 **File** 扫描与权限绑定后回传对话供预览和下载。
27. 作为安全管理员，我希望沙箱执行严格受控：仅在管理员启用沙箱、目标 **Agent Definition** 开启代码模式且当前 **User** 持有独立沙箱 **Permission**（并拒绝 **Impersonation**）时注入执行能力；强制 CPU/内存/磁盘/时长/输出字节上限与默认断网隔离，严禁在宿主机进程直接执行用户或模型生成代码。
28. 作为管理员，我希望在后台配置沙箱运行模式（关闭 / 受控远端沙箱 / 隔离容器网关，凭据加密不回显）并测试连通性；沙箱关闭或不可用时自动隐藏代码执行工具且不影响常规对话与文档型技能。
29. 作为审计员，我希望在 `/agent/runs` 运行详情中追溯每次沙箱执行的耗时、退出码、资源摘要与产出受管 **File** 引用（不含敏感凭据）。
30. 作为对话 **User** 与管理员，当已挂载的 **Agent Skill** 包含 `scripts/` 且沙箱已就绪并满足双重权限门禁时，我希望智能体能够安全调用该技能包中的脚本完成复杂任务（按只读方式挂载技能文件树与本会话授权附件，产出文件同样经受管 **File** 管线回传并记入运行记录与 **Audit Log**），无需重新上传或改造已有技能包。

## Implementation Decisions

### 总体分阶段交付约定

- 本规格按三个可独立验证与交付的阶段推进：
  - **阶段一**：**Agent Skill** 技能包目录、本地上传、多生态远程拉取与同步、只读文件浏览器、标准化导出及三层只读运行时；
  - **阶段二**：**MCP Tool Source** 卡片控制台、两步一体化抽屉、结构化认证、`mcpServers` JSON 导入与脱敏导出、以及 `Resources` / `Prompts` 消费与 Per-User OAuth 2.1；
  - **阶段三**：隔离代码沙箱运行时（`SandboxRunner`）、后台沙箱配置与受管 **File** 产物闭环，以及 **Agent Skill** 脚本沙箱执行桥接。
- 所有阶段同步维护 `zh-CN`、`en-US`、`ja-JP` 三语词条（ADR-0008）、遵循 OpenAPI 静态契约生成流程（ADR-0002），并严格遵循 `GLOSSARY.md` 规范术语与业务文案去技术化原则。

### 阶段一：Agent Skill 技能包目录、多源拉取与三层运行时

- **数据层与旧数据清理**：
  - 扩展 `agent_skills` 元数据列：新增可选 `version`、`license`、`compatibility`、来源类型 `sourceKind`（`upload`、`github`、`gitlab`、`clawhub`、`skillhub`、`skills-sh`、`url`、`inline`）、来源引用 `sourceRef`、归档摘要 `bundleSha256`、`hasScripts`、`fileCount` 与 `createdAt`。
  - 新增子表 `agent_skill_files` 存储规范化后的完整技能包文件树：外键 `skillId`（`ON DELETE CASCADE`）、规范化相对路径 `path`（与 `skillId` 联合唯一）、文件分类 `kind`（`skill`、`reference`、`asset`、`script`、`other`）、`sizeBytes`、`isText`、`sha256` 与原始二进制 `content`（`bytea`）。
  - 按已确认决策，不兼容旧手工技能：迁移脚本显式清空旧 `agent_skills` 记录后再施加新结构约束。
  - 将技能文件树直接存于 PostgreSQL 而非强制绑定对象存储，保证最小部署与测试零 S3 依赖、安装/同步/删除单事务原子性、Tier 3 资源 O(1) 按路径读取，并可在阶段三直接以只读文件映射挂载入沙箱。
- **标准化技能包解析与导出**：
  - 基于已选型的 `fflate` 与 `@tanstack/ai-skills`（`parseSkill`、`validateSkill`、`assertSafeResourcePath`）统一处理 `.zip` 归档与单文件 `SKILL.md`。
  - 解包强制安全护栏：拒绝绝对路径、父级目录穿越、符号链接与非法条目；限制压缩体积、解压总字节、单文件体积与文件数量上限；自动剥离仓库归档单层根目录、支持按 `subdir` 抽取多技能仓库中的目标子目录并忽略系统垃圾文件。
  - 按路径归类为 `skill` / `reference` / `asset` / `script` / `other`，完整保留 `scripts/` 且标明 `hasScripts`，计算确定性 `bundleSha256`，支持按需重新打包导出 `.zip`（配合 `content-disposition` 生成下载头）。
- **多生态外部源地址解析与安全拉取（参考 WeKnora 源解析）**：
  - 单一输入源解析器无歧义映射到 ClawHub（裸 slug、带版本、 `@owner/slug`、官方域名 URL）、SkillHub.cn、`skills.sh`（经 ClawHub 联合解析获取固定 commit 与子目录，404 时引导改用 GitHub 目录链接）、GitHub（仓库 / `tree` / `blob` / `archive` / `releases` / `codeload`）、GitLab（群组项目 / `/-/tree` / `/-/blob` / `/-/archive`）或 `.zip` / `.md` 直链；拒绝含糊的裸 `owner/repo`。
  - 全部外部拉取强制匿名、走 DNS-pinning SSRF 防护与 `allowedHosts`、限制最多 3 跳 handoff（每跳目标重新校验 SSRF）、透传 `AbortSignal` 并限制超时与响应体大小。
- **三层运行时与 OpenAPI 路由契约**：
  - `@tenson/agent` 的技能源完整实现 `@tanstack/ai-skills` 的 `list`、`load`、`listResources`、`readResource`、`listScripts`（阶段一固定返回 `executable: false, reason: "no-runtime"`）与 `readScript`，同时提供内置技能 `dept-audit-export` 的只读文件读取助手。
  - 路由覆盖目录查询（含权限内可见的内置只读技能 `isBuiltin: true`）、本地文件上传导入、远程源地址导入、治理更新（仅修改 `status`、`agentIds`、`requiredPermissions`，拒绝修改内置技能）、来源手动同步更新（刷新包体并保留既有治理配置）、文件树列表与单文本文件内容预览、`.zip` 导出与删除；保留程序化标准创建/替换接口作为未来智能体生成技能的接缝（管理端 UI 不暴露手写表单）。
  - 所有管理接口受 `agent:skill:*` **Permission** 守卫、阻断 **Impersonation**、执行 `assertPermissionsWithinActorScope` 反越权与已注册 **Agent Definition** 校验，并在 **Audit Log** 记录不含完整正文的结构化差异。
- **Admin 技能控制台与抽屉**：
  - 列表页重构为卡片网格（状态 `Tabs` + 搜索 + 字母徽章 + 来源/版本/含脚本徽章 + 关联智能体标签 + 快捷启停开关 + 末尾虚线新增卡片）。
  - 新增采用两步右侧 `Sheet`（Step 1：智能源地址输入或本地 `.zip`/`SKILL.md` 拖拽上传；Step 2：解析预览卡片 + 勾选关联 **Agent Definition** + 启用开关 + 默认折叠的高级 `PermissionSelector`）。
  - 已安装技能提供只读文件树预览抽屉（含导出 `.zip` 按钮与脚本待沙箱提示）与轻量治理配置抽屉（含远程源手动同步更新）。

### 阶段二：MCP Tool Source 一体化控制台与协议完备化

- **认证模型、能力白名单与 Per-User OAuth 2.1**：
  - 扩展 `agent_mcp_servers` 支持 `authMode`（`none` / `header` / `oauth2`）、非机密请求头配置（`authHeaderName` 与 `customHeaders`）、记录级 AAD 加密的凭据与 OAuth 客户端配置、`resourcePolicy` 与 `promptPolicy` 白名单；保持严禁 `stdio` 与完整 SSRF 防护。
  - 新增 `agent_mcp_user_tokens` 表按 `userId + serverId` 绑定记录级 AAD 加密存储个人 OAuth 2.1 访问/刷新令牌（支持 PKCE、`state` 防 CSRF、过期自动刷新与个人中心查看/一键撤销），严格禁止 **Impersonation** 使用、发起或撤销目标 **User** 令牌。
  - 扩展发现与测试接口同步返回远端 `tools`、`resources` 与 `prompts`；运行时将已批准的 `resources` 暴露为受控只读能力，将 `prompts` 接入对话 `/` 快捷菜单并由服务端二次鉴权；对未授权或令牌失效的 `oauth2` 服务向当前 **User** 返回清晰授权引导而不泄露他人令牌。
  - 提供脱敏 JSON 清单导出接口（严禁输出任何明文或密文凭据与 OAuth 密钥），以及支持卡片快捷启停与多 **Agent Definition** 绑定的更新契约。
- **Admin MCP 卡片控制台与两步一体化抽屉**：
  - 列表页升级为卡片网格（状态与协议筛选 + 搜索 + 协议与最近测试状态 + 关联智能体标签 + 可点击直达 Step 2 的“已启用 X / Y 工具”徽章 + 快捷启停开关 + 导出脱敏 JSON + 末尾虚线新增卡片）。
  - 合并原表单弹窗与发现抽屉为单一两步右侧 `Sheet`：
    - Step 1：顶部折叠式“从 JSON 导入”（纯前端解析 `mcpServers` 与单服务 JSON、自动推断传输协议与归类认证头、拦截 `stdio` 并给出清晰报错）、基本信息（含关联 **Agent Definition** 与启用开关）、连接配置、结构化认证（无认证 / 凭证请求头 / OAuth 2.1，编辑态独立保留/替换/清空凭据）、非机密自定义请求头（半填写行显式校验报错）及折叠的高级设置（以秒为单位的超时时间与 `PermissionSelector`）；保存后原地切换编辑态进入 Step 2。
    - Step 2：自动发起连接测试与发现，分标签展示并审批 `Tools`（启用、只读/写入需审批、参数 Schema 预览）、`Resources` 与 `Prompts` 白名单，支持刷新同步与一步保存生效。
  - 个人中心（Account Center）补充已授权外部 MCP OAuth 连接的状态查看与一键撤销入口。

### 阶段三：隔离代码沙箱与脚本型 Agent Skill 闭环

- **单一 `SandboxRunner` 执行边界与配置**：
  - 在 `@tenson/agent/code-mode` 定义高层 `SandboxRunner` 契约（输入：语言、入口脚本、只读输入文件映射、CPU/内存/磁盘/超时/输出上限；输出：截断后的 stdout/stderr、退出码、产出文件列表与资源指标），提供受控远端沙箱适配器（经 SSRF 与加密凭据治理）与自托管隔离容器沙箱网关适配器；架构测试禁止任何宿主机直接 `eval` 或 `child_process` 执行生成代码。
  - 后台提供沙箱运行模式配置（关闭 / 远端沙箱 / 容器网关，加密凭据不回显）与连通性探测；关闭或不可用时隐藏执行工具且不影响常规对话。
- **双重门禁、受管文件回流与运行审计**：
  - 新增独立沙箱执行 **Permission**（如 `agent:code:execute`）与 **Agent Definition** 级代码模式开关，双重授权且非 **Impersonation** 时方可注入执行工具。
  - 输入仅只读挂载当前 **User** 有权访问的本会话附件；产出文件经 MIME/扩展名与体积白名单校验后写入平台受管 **File** 存储、触发既有扫描并绑定会话归属，未通过扫描严禁展示或下载；对话流展示执行状态与文件卡片，`/agent/runs` 记录脱敏执行指标。
- **Agent Skill 脚本沙箱执行桥接**：
  - 当沙箱可用且满足双重门禁及技能 `requiredPermissions` 时，将 `agent_skill_files` 完整文件树只读挂载至沙箱工作目录，把 `@tanstack/ai-skills` 的 `listScripts` 从 `no-runtime` 升级为受控可执行；脚本执行复刻相同资源限额、默认断网、受管 **File** 回流与运行审计规则，且后台文件预览抽屉同步反映当前沙箱可执行状态。

## Testing Decisions

- **好测试的标准**：所有测试均面向外部 HTTP/OpenAPI 契约、权限与安全红线、运行时工具/资源/沙箱行为及用户可见 UI 交互，不耦合内部实现细节或 mock 数据库/服务层，确保内部重构时测试保持稳定且在行为回归时可靠失败。
- **后端集成测试主接缝（既有 `createApiTestHarness` + 真实 PostgreSQL + Worker）**：
  - **Skill 外部源拉取唯一新增接缝**：复用既有 SSRF `allowedHosts` 配置并在 Skill 源拉取器预留单一高层 `fetch` 边界，测试中路由到本地 `node:http` 模拟源服务器，端到端验证 GitHub / GitLab / ClawHub / SkillHub.cn / `skills.sh` / 直链拉取、多跳 handoff、SSRF 与非法重定向阻断、路径穿越与解压炸弹拒绝、文件树存储与预览、来源同步更新、`.zip` 导出往返、内置只读保护、`agent:skill:*` 权限反越权、**Impersonation** 阻断及脱敏 **Audit Log**。
  - **Agent 运行时测试接缝（复用现有 `fakeText`）**：通过真实对话接口验证 Tier 1 Catalog 过滤、Tier 2 `load_skill`、Tier 3a `read_resource` 读取 `references/` 与 `assets/`、Tier 3b `listScripts` 降级与沙箱接入后的受控脚本执行。
  - **MCP 测试接缝（复用现有本地模拟远程 HTTP/SSE MCP 服务器 + 本地模拟 OAuth 2.1 服务器）**：验证结构化认证、自定义非机密头、记录级 AAD 加密与日志脱敏、脱敏导出、`Tools` / `Resources` / `Prompts` 发现与白名单拦截、Per-User OAuth 2.1 令牌隔离/刷新/撤销、关联 **Agent Definition** 校验与 **Impersonation** 阻断。
  - **沙箱单一接缝（Fake `SandboxRunner`）**：常规集成测试注入受控 Fake `SandboxRunner` 验证双重门禁、超时/输出超限、技能文件只读挂载、脚本执行与受管 **File** 扫描回流闭环；另保留可选契约测试验证真实隔离沙箱适配器的断网与资源限制。
- **前端组件测试主接缝（既有 MSW `api-server` + `@testing-library/react`）**：
  - 直接渲染完整控制台与个人中心授权面板，验证 Skill 卡片网格/快捷启停/两步导入/只读文件浏览器/治理同步、MCP 卡片网格/快捷启停/两步抽屉/JSON 导入与 `stdio` 拦截/三标签审批/OAuth 授权状态，以及沙箱配置面板与对话执行卡片。
- **纯逻辑单元测试（零 I/O）**：
  - 覆盖 Skill 源地址解析矩阵、归档规范化与安全路径校验，以及 MCP `mcpServers` JSON 配置解析与协议/认证头归类逻辑。
- **Prior Art**：参考仓库既有 `agent-skills`、`agent-explicit-skills`、`agent-definitions`、`agent-mcp` 集成测试，受管文件上传/扫描测试，以及 `skills`、`mcp`、`definitions` Admin 组件测试。

## Out of Scope

- **后台 AI 助手生成 Skill 界面**：本期不在后台新增对话式技能生成器，仅保留程序化标准写入接口作为未来接缝。
- **私有 Git 仓库 / 私有 Skill 广场认证拉取**：外部源拉取仅面向公开匿名地址，不在多跳 handoff 链路中转发私有凭据；私有技能通过本地上传 `.zip` 或 `SKILL.md` 安装。
- **旧手工技能数据迁移兼容**：按已确认决策，迁移时直接清空既有旧 `agent_skills` 记录。
- **宿主机本地 `stdio` MCP 与宿主机直接执行代码**：继续严格禁止（ADR-0024），所有代码与技能脚本执行必须运行于隔离沙箱。
- **对外开放渠道、定时/事件自主运行、离线审批与安全护栏**：仍归属 P2 渠道与自主运行规格（`.scratch/agent-platform-channels-and-sandbox/`）。

## Further Notes

- **领域词汇表同步**：阶段一与阶段三落地后，建议通过 `/domain-modeling` 更新 `GLOSSARY.md` 中 **Agent Skill** 的定义并补充 **Code Sandbox** 术语。
- **与原 P2 规划的边界收敛**：原 P2 目录中的 `07`（隔离代码沙箱）、`08`（MCP `Resources` / `Prompts` 与 OAuth 2.1）及 `09`（Skill/MCP 导入导出）已整体迁移并吸收至本规格的 `01`–`08` 工单，原 P2 仅保留 `01`–`06`（护栏、OpenAI 网关、Widget、IM 渠道、自主任务、离线审批）。
