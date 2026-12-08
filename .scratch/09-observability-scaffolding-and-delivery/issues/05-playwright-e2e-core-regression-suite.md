# 05: Playwright 同域端到端核心闭环回归测试套件

**What to build:** 质量保障与研发人员能够运行一套自动化 Playwright E2E 回归测试，经由完整同域入口（默认本地开发同域代理入口，亦可经环境变量无缝指向生产 Caddy 同域入口），以真实浏览器端到端验证登录鉴权、组织与权限治理、行级 **Data Scope** 隔离、URL 查询状态还原、Excel 导出以及在线 **Session** 实时强退的核心业务主链路，为每次发布提供真实全栈信心兜底。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 在仓库中配置 Playwright 测试框架与根目录执行脚本（依赖归入 `devDependencies`），默认面向同域入口运行并支持通过环境变量切换目标地址（兼容本地开发同域代理与生产 Caddy 编排），失败时自动保留 trace / 截图便于排障
- [x] 提供确定性的 E2E 测试夹具与数据隔离/清理机制，确保测试可针对全新或重复执行的数据库稳定幂等运行，不污染种子 **Super Admin** 与基础系统数据
- [x] 覆盖认证登录链路：使用错误密码登录时界面正确展示失败提示且停留在登录页；使用有效 **Super Admin** 凭证登录后成功进入后台首页并加载权限菜单
- [x] 覆盖组织授权与 **Data Scope** 隔离闭环：以 **Super Admin** 新建测试 **Department**、创建带特定 **Data Scope**（如本部门）的 **Role**、创建归属该 **Department** 的普通 **User** 并赋权；随后在独立浏览器上下文登录该普通 **User**，验证其仅能看到范围内记录、跨 **Department** 数据被严格隔离且无权访问未授权操作
- [x] 覆盖列表筛选与 URL 状态还原：在标准分页列表页应用关键词/状态筛选与分页条件，校验浏览器 URL Search Params 同步更新，执行页面硬刷新后筛选条件与列表结果准确还原
- [x] 覆盖 Excel 导出链路：触发 **User** 列表导出（验证文件下载成功且非空，并覆盖异步 **Export Job** 通知/导出中心下载闭环）
- [x] 覆盖在线 **Session** 实时强退闭环：同时保持普通 **User**（已建立 SSE 连接）与 **Super Admin** 两个独立浏览器上下文，由 **Super Admin** 在在线监控页面强退该普通 **User** 的活跃 **Session**；验证普通 **User** 浏览器立即弹出被强退下线提示弹窗，且后续接口请求或页面跳转被即时拦截至登录页
- [x] 确保新增测试代码与配置通过全仓格式校验、类型感知 Lint 与 Typecheck

**Resolution note:** 已完成 Playwright 配置（`playwright.config.ts`、`e2e/tsconfig.json`、根命令 `pnpm test:e2e`）、幂等命名空间夹具与逆序清理机制（`e2e/helpers/fixtures.ts`）及 5 项全链路核心回归用例（`e2e/core-regression.spec.ts`）；针对本地真实同域栈（API + Admin + PostgreSQL 17 + Redis 7 + RustFS）完成实测，5/5 全部通过（17.8s），且格式、Lint 与 Typecheck 零错误。
