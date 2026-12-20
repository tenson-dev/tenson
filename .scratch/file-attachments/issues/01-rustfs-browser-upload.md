# 01: 新桶浏览器直传

**What to build:** 二开者按项目默认流程初始化本地 RustFS 后，可以直接用后台现有上传控件上传并确认文件。重复初始化后，已上传的文件仍可使用。（用户故事 1）

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] 从空环境创建私有桶，初始化流程按 `APP_URL` 的来源配置存储端跨域访问。浏览器能访问预签名地址所用的存储端点，无需手工修改桶配置。
- [x] 在真实浏览器中以具有 `system:file:upload` 的 **User** 选择两个内容不同的文件。预检允许实际签名所需的请求头，预签名 PUT 和服务端确认均成功，文件名、大小和对象内容与本地文件一致。
- [x] 重复执行初始化，两个原对象的内容保持不变，浏览器仍能上传并确认新文件。直接匿名读取私有对象失败。
- [x] 沿用现有上传归属、格式和大小限制。无上传权限的 **User** 不能申请直传，其他 **User** 不能代为确认。保留上传确认的 **Audit Log**。
- [x] 把新桶初始化、真实浏览器直传和重复初始化纳入可重复执行的验证，记录本地启动与验证步骤。

## Comments

2026-12-12 在独立 Compose 项目中以空数据卷启动 PostgreSQL、Redis 和 RustFS。修复前预检响应缺少允许来源，两份文件取得预签名后都未能确认。修复后 Chromium 通过「组件展示 → 文件上传」上传两份文件，重跑 `rustfs-init` 后又上传一份。三份文件名、大小和下载字节均与原件一致，匿名读取返回 403。更改带路径的 `APP_URL` 后，只有新来源通过预检。生产 Compose 未向初始化器注入本地来源。

在独立本地环境按 README 启动服务，执行 `E2E_RUSTFS_REINIT=1 pnpm test:e2e e2e/rustfs-upload.spec.ts` 重现。上传权限、归属、格式、大小及 **Audit Log** 由 `pnpm --filter @tenson/api test:integration tests/integration/storage.test.ts` 验证。
