# 09: 统一六个测试入口并核对收集范围

**What to build:** 开发者可以根据运行环境选择测试命令。每个入口都能说明实际执行了哪些用例，常规测试完整覆盖独立规则和容器集成行为。（第 3 批 · [用户故事 2、3、5、6、7、9、10、12、13、15、16](../spec.md#user-stories)）

**Blocked by:** [07 独立验证官网架构、文档、搜索和预渲染](07-web-docs-search-and-build.md)、[08 验证国际化检查器、模块生成及生成后的仓库约束](08-tooling-and-scaffold-verification.md)

**Status:** ready-for-agent

- [ ] 沿用 pnpm、Turborepo、Vitest 和 Playwright。根命令编排工作区套件，保留定向运行能力。核对任务输入、依赖和缓存，测试变更和构建产物变化能触发相应验证。
- [ ] `pnpm test:unit` 在无 Docker 且无 Admin、Web 构建产物时通过。实际覆盖普通业务逻辑、Node 与 DOM 组件、静态架构、国际化检查器及生成器常规测试。
- [ ] `pnpm test:integration` 只运行 API 和 DB 的真实服务场景。按完整用例名、工作区和参数比较，普通与集成两组交集为空，`pnpm test` 恰好执行两组并集，仓库级和工具检查均在其中。
- [ ] `pnpm test:build` 只验证 Admin 和 Web 本次构建。分别在产物存在与缺失时实际运行，确认缺失不会被跳过或被旧的成功缓存遮蔽。
- [ ] `pnpm test:e2e` 仅收集 Playwright 业务流程，`pnpm test:scaffold-e2e` 仅启动生成器端到端流程。两类流程均不被常规命令隐式触发，脚手架主动复核生成代码的回归场景单独核算。
- [ ] 逐一记录六个入口的用例范围和验证结果，核对拆分后的工作区仍可单独运行。CI 使用相应命令时保留现有运行条件与并发限制，`pnpm check` 通过。
