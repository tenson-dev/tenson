# 02: API 错误契约、静态 Zod 校验与 Better Auth/中间件本地化

**What to build:** 彻底消除后端错误响应与表单校验中的硬编码中文及中英混杂现象：**User** 在 `zh-CN`、`en-US` 或 `ja-JP` 下触发任何业务异常、权限拒绝、限流、幂等冲突、CAPTCHA 校验、登录/改密/重置密码失败、数据库唯一性/外键冲突或请求体参数校验失败时，均能收到与当前 **Locale** 一致且业务友好的本地化提示，同时保持 OpenAPI 既有 9 个粗粒度 `ErrorCode` 向后兼容与静态 Zod Schema 导出能力。

**Blocked by:** 01: i18n 基础契约、偏好双层存储与热切换主干

**Status:** ready-for-agent

- [ ] `@workspace/shared` 与 `apps/api` 的 OpenAPI `ErrorResponse` 契约保留既有 9 个稳定 `ErrorCode` 不变，扩展可选 `messageKey`（及按需 `messageParams`）字段，运行 `pnpm openapi:sync` 确认 `pnpm openapi:check` 零漂移。
- [ ] `DomainError` 支持结构化词条键与插值参数构造，全局 `resolveHttpError(err, locale)` 统一本地化处理所有业务 `DomainError`、鉴权/权限/反越权/限流/幂等/CAPTCHA/请求体上限/404 中间件、Better Auth 异常映射（登录失败、封禁、无效重置令牌、旧密码错误、恢复原操作者会话失败等）以及 PostgreSQL `23505`/`23503` 约束错误，彻底清除残留硬编码中英文响应字符串。
- [ ] `@workspace/shared`（密码、个人资料、富文本白名单、文件上传、Excel 文件元信息）与 `apps/api` 各模块静态 Zod Schema 全部改用结构化校验键表达面向用户的业务规则（不改写为运行时工厂，保持 OpenAPI 静态导出兼容）。
- [ ] `apps/api` 的 OpenAPI `defaultHook` 与 `apps/admin` 的表单错误映射层统一按当前 **Locale** 翻译校验 issue 中的结构化校验键与参数，仅对未显式标注的底层结构/类型错误按语种回退至 Zod v4 内置 `zhCN()` / `en()` / `ja()` locale，并使用符合语种习惯的分隔符拼接多条摘要。
- [ ] 修复日志留存内置 **Scheduled Job** 依赖中文名称判定的耦合，改为基于稳定标识（`handlerKey` / 常量键）识别，同时确保既有日志留存集成测试全部通过。
- [ ] 补齐三语（`zh-CN` / `en-US` / `ja-JP`）API 错误响应、Better Auth 错误映射、静态 Zod 校验与共享校验器的单元与集成测试，且 `pnpm check`、词条一致性门禁与受影响工作区测试全部通过。
