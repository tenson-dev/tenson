# Dual-plane AuthN (Better Auth) and AuthZ (custom RBAC + Data Scope)

Better Auth provides credential verification, password hashing, **Session** lifecycle, **User** suspension, and **Impersonation** primitives inside `apps/api/src/modules/sessions`. Hono enforces application **Permissions** and five-level **Data Scope** using custom domain tables, so **Departments** and **Roles** can change independently of a **Session**.

## HTTP boundary

The original `@workspace/auth` package exposed separate `./server` and `./client` entries and mounted Better Auth's native handler at `/api/auth/*`. Maintaining that mount relied on a denylist keeping pace with every Better Auth endpoint. The browser also needed a second client for two operations, with separate rate-limiting and error handling.

Hono OpenAPI explicitly exposes sign-in, sign-out, and password recovery under `/api/auth`. The shared HTTP layer handles trusted origins, rate limiting, CAPTCHA, and errors. The Session governance service calls Better Auth in process and forwards `Set-Cookie` headers for sign-in and sign-out. The Admin uses one generated client, `@workspace/api-client`, and the public authentication routes share the static contract with the rest of the API.

## Considered options

- **Custom JWT + refresh token + `token_version` auth** would require implementing immediate **Session** revocation, credential storage, **User** suspension, and **Impersonation** primitives.
- **Better Auth `admin()` / `organization()` dynamic access control** cannot express hierarchical **Department** subtrees or the union of five-level **Data Scope** rules.

## Consequences

- **Primary keys**. Better Auth `user.id` stays `TEXT`. `sys_departments.id` uses `BIGINT` to keep PostgreSQL `ltree` paths compact. Foreign keys referencing a **User** use `TEXT`.
- **User suspension**. `user.banned` is the authoritative suspension field. Protected Hono routes apply custom **Permission** and **Data Scope** checks to suspension, **Session** revocation, password resets, and **Impersonation**.
- **Zero-window Session revocation**. Better Auth uses Redis `secondaryStorage` with `cookieCache` disabled. Admission checks the authoritative **Session** and **User** rows so revocations and suspensions take effect on the next protected request. **Authorization Snapshots** live in separate Redis keys (`authz:user:{userId}`) and are invalidated when **Role** or **Department** changes affect authorization.
