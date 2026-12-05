# 04: 交付 `apps/admin` 登录页、SSR Cookie 透传守卫与模拟登录横幅

**What to build:** 为后台操作者交付完整的浏览器登录与会话保护体验：未登录访问受保护页面时在服务端渲染阶段即平滑拦截跳转登录页并在登录后回到原页面；已登录用户可随时安全登出；处于 **Impersonation** 状态时页面顶部常驻醒目身份提示横幅并支持一键退出恢复原身份。

**Blocked by:** 02: 接入 Login Log 审计、认证防爆破限流与可选 CAPTCHA, 03: 实现账号封禁/强退零延迟生效与 Impersonation 服务端边界

**Status:** resolved

- [x] 在 `apps/admin` 实现简体中文未登录布局与登录页（用户名/密码表单、后端错误提示、按环境可选渲染 Turnstile 组件）
- [x] 实现受保护后台布局的 `beforeLoad` SSR Cookie 透传校验：服务端渲染与客户端导航均经由同域 `apps/api` 验证当前 **Session**，未登录自动重定向至登录页并保留回跳 `redirect` 参数
- [x] 校验回跳 `redirect` 参数仅允许站内安全相对路径，拒绝外部域或协议跳转（防开放重定向漏洞）
- [x] 顶栏提供退出登录操作，点击后吊销服务端 **Session**、清空本地状态并跳转登录页
- [x] 受保护布局检测当前 **Session** 含 `impersonatedBy` 时，在顶部渲染高对比度常驻横幅显示正在模拟的目标 **User** 并提供“结束模拟”按钮恢复原 **Session**
- [x] 补充前端路由守卫与回跳校验测试，并通过本地 `http://localhost:3000`（Vite 同源代理）验证刷新受保护页面无未授权闪屏、登录回跳与登出全流程通畅

**Resolution note:** 已在 `apps/admin` 拆分 `_auth`（简体中文登录页与可选 `TurnstileWidget`）和 `_dashboard`（SSR Cookie 透传 + 客户端同域守卫、顶栏登出与高对比度 **Impersonation** 横幅），落地防开放重定向校验 `sanitizeRedirectTarget` 与路由守卫单测，确认生产产物零服务端模块泄漏，并在本地 `http://localhost:3000` 完成 7 项 SSR 重定向、登录、刷新与登出实测。
