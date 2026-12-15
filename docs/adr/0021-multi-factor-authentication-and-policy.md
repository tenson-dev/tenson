# ADR-0021: Multi-Factor Authentication (TOTP, WebAuthn/Passkey, Recovery Codes) and Policy Enforcement

## Status

Accepted

## Context

The native Cookie **Session** architecture (ADR-0011, ADR-0019) provides Argon2id password hashing, login lockout, password lifecycle controls, and **Impersonation** governance, but lacked second-factor authentication for privileged back-office **Users**. Open-source enterprise deployments need:

- TOTP authenticator apps and phishing-resistant WebAuthn/Passkeys as **MFA Factors**.
- Single-use **Recovery Codes** for account recovery without weakening storage guarantees.
- Runtime **System Settings** (`sys.security.mfaPolicy`, `sys.security.mfaRequiredRoles`) supporting `off`, `optional`, `required_all`, and `required_roles` enforcement without redeployment.
- Strict separation between password verification and active **Session** issuance, plus **Impersonation** isolation and governed administrator MFA reset.

## Decision

1. **Session Module Ownership (ADR-0011 Extension)**:
   All four MFA tables (`sys_mfa_totp`, `sys_mfa_webauthn_credentials`, `sys_mfa_recovery_codes`, `sys_mfa_challenges`) and their cryptographic primitives live exclusively under `apps/api/src/modules/sessions/` and `packages/db/src/schema/auth.ts`, guarded by `tests/architecture/sessions.test.ts`.

2. **Credential Storage & Anti-Replay**:
   - **TOTP secrets** are encrypted with record-context-bound AES-256-GCM AAD (`{ table: "sys_mfa_totp", column: "secret_encrypted", recordId: userId }`, ADR-0020). `last_used_counter` is updated atomically inside a locked transaction so a 30-second code cannot be replayed.
   - **WebAuthn/Passkey credentials** are verified with `@simplewebauthn/server` against the derived RP ID (`appUrl` hostname) and Trusted Origins (`appUrl` + `trustedOrigins`). Non-zero `signCount` values must strictly increase to reject cloned/replayed authenticators.
   - **Recovery Codes** are generated as 10 unambiguous codes (`XXXX-XXXX`), shown once on first enrollment or explicit regeneration, stored solely as per-User keyed HMAC-SHA256 hashes, and consumed atomically (`used_at`).

3. **Two-Step Sign-In Without Pre-2FA Sessions**:
   - When `sys.security.mfaPolicy !== "off"` and a **User** has at least one enrolled **MFA Factor**, `POST /api/auth/sign-in` issues no `sys_sessions` row and sets no `sid`/`__Host-sid` Cookie. Instead, it creates a 5-minute `sys_mfa_challenges` row (`purpose = 'login'`), sets a dedicated HttpOnly `mfa`/`__Host-mfa` Cookie, and returns `{ mfaRequired: true, methods }`.
   - Second-factor verification (`POST /api/auth/mfa/verify`) participates in account-level login lockout, records failures and final success in **Login Logs**, atomically deletes the login challenge, clears the `mfa` Cookie, and issues a full **Session** Cookie.
   - Expired `sys_mfa_challenges` rows are purged in batches by the built-in `cleanupExpiredAuthRecords` **Scheduled Job**.

4. **Forced MFA Policy & Restricted Onboarding State**:
   - Mirrors the forced password change gate: when a **User** matches `required_all` or `required_roles` (`sys.security.mfaRequiredRoles`) without an enrolled **MFA Factor**, `readSession()` flags `mfaSetupRequired = true`, `createAuthMiddleware` returns `403` with `messageKey = "errors.mfaSetupRequired"` and `messageParams.action` (`"setupMfa"` or `"stopImpersonation"`), and Admin redirects to `/mfa-setup`.
   - Only MFA enrollment routes (`/api/me/mfa`, `/api/me/mfa/totp/{setup,verify}`, `/api/me/mfa/webauthn/register/{options,verify}`), `/api/sessions/stop-impersonating`, and `/api/auth/sign-out` are accessible during this state. Once enrolled, removing the last remaining **MFA Factor** is blocked while the mandatory policy applies.

5. **Impersonation Isolation & Governed Admin Reset**:
   - All `/api/me/mfa*` endpoints enforce `blockImpersonation: true`, and Admin hides MFA details during **Impersonation**.
   - Sensitive self-service MFA mutations (`totp/setup`, `totp/disable`, `webauthn/register/options`, `webauthn/{id}/delete`, `recovery-codes/regenerate`) require current password re-authentication and fail-closed Audit Log redaction.
   - Administrators with `system:user:reset-mfa` (`POST /api/users/{id}/reset-mfa`) can reset another governable **User**'s MFA within their **Data Scope** (subject to anti-privilege-escalation, **Super Admin** protection, no self-reset, and `blockImpersonation: true`). Resetting deletes all MFA rows, revokes all active **Sessions** with realtime `SESSION_REVOKED` (`sessionRevocation.mfaReset`), and writes an **Audit Log**.

## Consequences

- Existing non-MFA logins keep the exact `{ userId, username, name }` response contract.
- Deploying MFA requires only running the standard Drizzle migration (`0033_add_mfa_tables.sql`); default `sys.security.mfaPolicy = "optional"` enables opt-in MFA immediately without disrupting existing accounts.
