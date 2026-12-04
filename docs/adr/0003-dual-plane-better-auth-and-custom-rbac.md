# Dual-plane AuthN (Better Auth) and AuthZ (custom RBAC + DataScope)

We delegate authentication, session lifecycle, password storage, account banning, rate limiting, and impersonation to Better Auth (`@workspace/auth`, strictly split into `./server` and `./client` package exports), while keeping hierarchical **Departments**, runtime-editable **Roles**, **Permissions**, and five-level **Data Scope** in custom domain tables and Hono middleware. Better Auth's `admin()` plugin is built for static platform roles and cannot model an arbitrary-depth `ltree` organization tree or unioned row-level scopes, and storing permissions in session cookies hits the 4 KB limit and prevents instant server-side invalidation.

## Considered Options

- **Custom JWT + refresh token + `token_version` auth**: Full control, but duplicates session management, banning, rate limiting, CAPTCHA, and impersonation that Better Auth provides out of the box.
- **Better Auth `admin()` / `organization()` dynamicAccessControl for all AuthZ**: Avoids custom RBAC tables, but cannot express hierarchical department subtrees or five-level `Data Scope` unions.

## Consequences

- **Primary key boundary**: Better Auth `user.id` remains `TEXT`, whereas `sys_departments.id` remains `BIGINT` to keep PostgreSQL `ltree` paths compact; all user foreign keys (`sys_user_roles.user_id`, `created_by`, `sys_audit_logs.user_id`) use `TEXT`.
- **Single disable state**: Account enable/disable reuses Better Auth's native `user.banned` field rather than adding a parallel custom `status` column, guaranteeing immediate session revocation on disable.
- **Single RBAC enforcement gate**: Admin actions (ban/unban, session revocation, impersonation) are exposed only through `apps/api` business routes guarded by custom `requirePermission(...)`, never directly via Better Auth's `/api/auth/admin/*` endpoints.
- **Zero-window revocation**: Better Auth uses Redis `secondaryStorage` with `cookieCache` disabled so forced sign-out and bans take effect on the very next request; **Authorization Snapshots** live in separate Redis keys (`authz:user:{userId}`) invalidated on role/department mutations without logging users out.
