# 01: 升级运行基线至 Node 24 LTS 并实现原生 Argon2id / 令牌 / Cookie 安全原语

**What to build:** 在不中断现有认证与业务行为的前提下，将全仓运行与交付基线升级至 Node 24 LTS（解锁零外部依赖的原生 `node:crypto.argon2`），并在 `apps/api` 的 `sessions` 模块交付经过严格单元测试验证的 Argon2id 密码哈希、域分离 `HMAC-SHA256` 令牌派生与单 Cookie（`sid` / `__Host-sid`）编解码原语，为后续替换 Better Auth 奠定零第三方密码学依赖的安全基座。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 全仓 Node.js 引擎约束提升至 `>=24.10.0`，工作区共享目录中的 `@types/node` 升级至 v24，所有服务端与共享包构建目标切换至 `node24`
- [ ] `apps/api` 与 `apps/admin` 生产及构建容器基础镜像切换至 `node:24-alpine`（保持 `--ignore-scripts` 与零原生插件编译约束），CI 流水线全部作业升级至 Node 24，仓库 README 与文档站入门环境要求同步更新
- [ ] 在 `apps/api` 的 `sessions` 模块交付原生异步 Argon2id 密码原语：采用 `node:crypto.argon2("argon2id")` 与 OWASP 基线参数（`memory = 19456` KiB、`passes = 2`、`parallelism = 1`、`tagLength = 32`、16 字节随机盐），以标准自描述 PHC 字符串格式编解码并使用常时间比较完成校验
- [ ] 密码原语提供进程内预计算的占位 Argon2id 哈希（供未知用户名登录平衡响应耗时）以及进程级并发上限信号量（上限 `4`），防止并发登录洪峰或批量导入导致内存尖刺
- [ ] 交付原生令牌与单 Cookie 原语：原始令牌使用 256-bit CSPRNG `base64url` 生成，落库哈希通过 `HMAC-SHA256(secret, "${purpose}:${rawToken}")` 以 `"session"` 与 `"password-reset"` 域分离派生 64 位十六进制摘要；Cookie 编解码根据 `APP_URL` 协议在 HTTPS 下自动签发/解析/清理 `__Host-sid`（`Secure; HttpOnly; SameSite=Lax; Path=/`，无 `Domain`），在 HTTP 下使用 `sid`（`HttpOnly; SameSite=Lax; Path=/`）
- [ ] 新增轻量纯加密单元测试覆盖 PHC 编解码与篡改拒绝、常时间校验、并发上限 `4` 生效、`"session"` 与 `"password-reset"` 域分离互不匹配、`AUTH_SECRET` 变更导致旧哈希失效以及 HTTP/HTTPS Cookie 契约，且既有全仓 `pnpm check` 与受影响测试全绿
