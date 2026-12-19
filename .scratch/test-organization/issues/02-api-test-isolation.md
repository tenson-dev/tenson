# 02: 按业务整理 API 测试并隔离容器初始化

**What to build:** API 开发者按业务找到用例，单独验证密码、导出和请求上下文时无需 Docker。只有真实应用集成测试会启动依赖服务。（第 1 批 · [用户故事 1、2、3、4、5、12、16](../spec.md#user-stories)）

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 迁移前核对当前 API 的用例、参数、跳过状态和执行条件。按实际依赖对照原有 13 个普通测试文件和 36 个集成测试文件，逐项标明拆分去向。
- [x] 按工作区的 `unit`、`integration`、`architecture` 和 `support` 分组。**User** 管理、导入、导出及手机号测试能按同一业务主题找到，**Session**、授权、**Department**、**Notice**、**System Setting**、监控和进程生命周期等场景分别可定位。
- [x] 将 Sentry 适配器和请求上下文的独立验证与真实应用错误处理请求分开。在 Docker 不可用时运行普通测试和静态约束，确认未触发 PostgreSQL、Redis 或 RustFS 初始化。
- [x] 真实请求保留数据库模板、独立数据库和 Redis 隔离，并按场景使用 RustFS。单独运行和整组运行均验证资源释放，保留 SSE、关闭进程与导入导出的原有断言。
- [x] 测试环境、仅供测试的内存存储、子进程和浏览器测试用的 API 启动入口移出生产源码。校准启动命令、架构扫描与路径引用，验证真实入口启动和关闭，生产模块不再导出测试实现。
- [x] 更新 API 包内收集、类型检查及相关工作区规范。现有仓库约束仍覆盖生产代码，定向运行、整包运行与 `pnpm check` 通过。逐项核对无漏跑、重复收集或新增跳过。

## Comments

### 迁移核对

迁移前共 49 个文件，含 13 个普通文件和 36 个集成文件。按 Vitest 实际展开的完整标题和参数逐条比对 248 个用例。迁移后分为 51 个文件，原用例没有重名、遗漏或新增跳过。通过 TypeScript 语法树提取迁移前后测试文件中含有 `expect` 调用的语句，按调用计数均为 2,419 处，去除格式差异后逐项一致。

| 目标组              | 迁移内容                                                                                         | 用例 |
| ------------------- | ------------------------------------------------------------------------------------------------ | ---: |
| 普通                | 环境配置 10、日志与请求等基础能力 28、Excel 8、导出 3、Scheduled Job 22、密码 4、存储 3          |   78 |
| 架构                | 启动测试中的运行期迁移限制、可观测性测试中的入口静态导入限制                                     |    2 |
| 集成 · 身份与组织   | Session 38、授权和 Role 7、Department 4、User 管理与导入导出及手机号 16                          |   65 |
| 集成 · 业务与运行时 | 日志 16、导出 5、监控 12、Notice 12、System Setting 和 System Config 24、字典及存储 8、运行时 26 |  103 |

Sentry 的禁用行为和请求上下文测试留在普通组。应用错误处理与 Impersonation 场景使用真实应用请求，归入运行时集成组。两个项目共享内存事件接收器，只有集成项目拥有数据库和 Redis 容器。

### 验证记录

- 禁止加载 Testcontainers 并将 Docker 地址设为不存在的套接字后，`pnpm --filter @tenson/api test:unit` 的 80 项全部通过。
- 首次运行 `pnpm --filter @tenson/api test:integration` 时 166 项通过，2 项子进程启动超时。保留原有就绪条件和超时值，单独重跑这两项均通过，验证了生产入口、SSE 和关闭信号。
- 整包运行 `pnpm --filter @tenson/api test --maxWorkers=3` 通过 248 项，包含全部 168 项集成用例，零失败、零跳过。
- Admin 架构测试 8 项和 `pnpm check` 通过。

### 审查复验

原 51 个文件拆为 53 个，248 个用例不变。独立的 **User** 导入行校验从 `unit/excel/streaming.test.ts` 移到 `unit/users/import-row.test.ts`。内存存储的上传、查询与删除从 `unit/exports/registry.test.ts` 移到 `unit/storage/in-memory-object-storage.test.ts`。普通组现有 Excel 7 项、导出 2 项、存储 4 项、User 1 项，其他分组不变。

两项迁移及注册表留下的两项只调整父级标题，具体用例名、参数与断言不变。`pnpm --filter @tenson/api test:unit tests/unit/users tests/unit/storage` 选中并通过 5 项。普通与架构整组 80 项也通过。
