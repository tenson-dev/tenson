# 03: 自托管轻量容器沙箱网关（`sandbox-gateway`）

**What to build:** 提供一个独立部署、与 API/Worker 完全进程隔离的轻量自托管容器沙箱网关服务（`services/sandbox-gateway/`），直接对接 `@tenson/agent/code-mode` 的 `container_gateway` 协议（`POST /probe` 与 `POST /run`），并通过 `docker-compose.yml` 的 `profiles: [sandbox]` 支持一键本地启动。网关强制 Bearer 令牌鉴权、默认 `--network=none` 断网、只读挂载输入文件与技能包、CPU/内存/磁盘/PID/超时/输出字节硬上限及执行后容器彻底销毁（并支持可选配置 gVisor `runsc` 运行时），使自托管部署和本地开发无需第三方云沙箱即可真实执行 Python / JavaScript 代码分析与脚本型 **Agent Skill**。

**Blocked by:** None (can start immediately; 直接对接已完成交付的 `agent-skill-and-mcp-redesign` 07–08 契约)

**Status:** ready-for-agent

- [ ] 新建独立轻量服务 `services/sandbox-gateway/`（不纳入 `apps/api` 或 `apps/worker` 运行时依赖，不破坏既有 `tests/architecture/code-sandbox.test.ts` 宿主机零执行红线），实现与 `packages/agent/src/code-mode/index.ts` 完全兼容的 `POST /probe` 与 `POST /run` 契约及 Bearer 令牌恒定时间比对鉴权
- [ ] 实现硬化临时容器执行器与专用精简沙箱执行镜像（内置 Python 3 + 常用数据分析/绘图库如 `pandas`/`matplotlib`/`openpyxl`/`pillow` 及 Node.js LTS）：强制 `--network=none`、`--read-only`、`--cap-drop=ALL`、`--security-opt=no-new-privileges`、非 root UID、`--cpus`、`--memory`、`--pids-limit`、超时强杀与执行后彻底删除临时目录与容器，并支持通过 `SANDBOX_CONTAINER_RUNTIME` 切换 `runsc`（gVisor）
- [ ] 网关层强制二次校验所有只读输入路径与输出路径（防路径穿越、符号链接逃逸、超限单文件/总输出体积、并发执行上限与请求体大小上限），并回传准确的 `exitCode`、`timedOut`、截断后的 `stdout`/`stderr`、`outputFiles`（仅限 `outputs/` 下文件）与 `metrics`
- [ ] 在 `docker-compose.yml` 中以 `profiles: [sandbox]` 新增 `sandbox-gateway` 可选服务及 `.env.example` 配置项说明，补充三语自托管沙箱部署文档（涵盖本地启动、`AI_SANDBOX_ALLOWED_HOSTS` 配置、后台 `/agent/settings` 连通性测试与生产 `runsc` 硬化建议）
- [ ] 通过网关单元测试（令牌鉴权、路径安全、输出截断、并发与体积限额）及可选真实 Docker 契约测试（验证 Python 图表生成、JavaScript 执行、只读技能包挂载、`--network=none` 断网阻断与超时强杀），确认可在后台 `/agent/settings` 测通并端到端跑通脚本型 **Agent Skill**
