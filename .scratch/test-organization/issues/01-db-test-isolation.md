# 01: 分开运行 DB 纯函数与真实数据库测试

**What to build:** 数据库维护者可以在没有 Docker 的环境验证计算规则，在有容器的环境独立验证 **Data Scope**、数据库行为和迁移。API 仍能通过 DB 的测试专用导出准备指定迁移版本的数据。（第 1 批 · [用户故事 1、2、5、6、16](../spec.md#user-stories)）

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 迁移前核对当前 DB 的测试清单，记录完整用例名、参数、运行环境和跳过状态。以原有 2 个普通测试文件、3 个集成测试文件为盘点起点，纳入分支上的新增用例。
- [ ] 普通计算与真实服务测试分别归入包内 `unit` 和 `integration`。无 Docker 时能独立验证字段加密与 LIKE 转义，运行过程不创建任何容器。
- [ ] 在 Docker 环境单独验证真实数据库、**Data Scope** 和迁移。验证迁移命令仍定位到正确的迁移资源，数据库和 Redis 资源按原生命周期释放。
- [ ] 迁移辅助能力归 `support`，保留 `@workspace/db/testing` 的使用方式。DB 迁移测试与 API 的 **Notice** 发布迁移场景都能使用该能力，生产入口不引入测试依赖。
- [ ] DB 的定向测试、全包测试、类型检查和 Lint 覆盖新位置。核对两组用例互斥且并集完整，记录结果并通过 `pnpm check`。
