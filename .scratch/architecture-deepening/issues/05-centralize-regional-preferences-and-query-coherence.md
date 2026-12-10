# 05: 集中客户端 Locale / Time Zone 偏好与本地化查询一致性

**What to build:** 用单一可测试的客户端地区偏好控制器统一管理 **Locale** 与 **Time Zone** 状态、请求头提供、错误翻译与本地化查询失效，修复窗口聚焦同步 **Time Zone** 时的陈旧 Cookie 闭包、**Job Log** 任务筛选在切换 **Locale** 后滞留旧语种以及文件传输错误丢失 `details[]` 字段明细三项真实问题。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 抽离不依赖 React 树的客户端地区偏好控制器，通过注入的 Cookie 存储、浏览器 **Time Zone** 探测、词条加载、偏好持久化与查询失效适配器运行，同步提供当前 `Accept-Language` / `X-Timezone` 请求头与当前 **Locale** 翻译器
- [ ] 删除通过抓取 DOM Cookie 并反复异步导入词条目录获取翻译器的浅层 `browser-messages` 模块
- [ ] 修复「跟随设备时区」模式下的窗口 `focus` 监听逻辑，每次聚焦重新读取最新 Cookie 并与当前设备 **Time Zone** 比较同步，不再捕获挂载时的陈旧 Cookie 值
- [ ] 统一文件上传、受控下载、批量导入与常规接口变更的 HTTP 错误格式化逻辑，使文件传输与导入场景同样展开并本地化服务端 `details[]` 字段校验明细
- [ ] 将全部依赖服务端 **Locale** 投影的查询路径（包括权限、字典、**Scheduled Job** 列表、处理器目录、Cron 预览与缓存概览）统一纳入单一 **Locale** 查询失效注册表，移除监控页面中 4 处手工注入 `accept-language` 请求头的隐式缓存键写法，确保切换 **Locale** 后 **Job Log** 的任务选择器与全部监控页同步刷新
- [ ] 通过注入内存适配器对地区偏好控制器补齐自动化测试，覆盖热切换、词条加载失败回退、**Impersonation** 不写目标账户偏好、`focus` 最新 Cookie 同步、错误 `details[]` 展开与完整本地化查询失效；全仓 `pnpm check` 与 `apps/admin` 测试全绿
