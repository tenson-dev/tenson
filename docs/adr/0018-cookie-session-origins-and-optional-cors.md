# Cookie Session origins and optional API CORS

Admin continues to use the same-origin proxy defined in [ADR-0001](0001-standalone-api-and-admin-boundary.md) and the host-only Cookie from [ADR-0011](0011-native-cookie-session-authn-and-argon2id.md). A separately hosted client can opt into cross-origin API access. Reading a response and authorizing a Cookie **Session** write require separate decisions.

## Decision

- `APP_URL` and `TRUSTED_ORIGINS` define the **Trusted Origins**. Credential endpoints and the Cookie **Session** chain in `runtime.protect` check every method except GET, HEAD and OPTIONS, including queue dashboard writes. An explicit Origin takes precedence. Without it, only same-origin Fetch Metadata establishes browser trust. If Fetch Metadata is absent or reports no initiator, check the Referer origin when supplied. Clients without browser headers keep the existing API behavior.
- `CORS_ALLOWED_ORIGINS` defaults to empty. When configured, Hono handles preflight and actual requests under `/api/*` for exact HTTP(S) origins. Unlisted cross-origin requests receive 403. A listed origin can use credentials only if it is also a **Trusted Origin**. The Admin origin continues to work without an allowlist entry.
- A future verified Bearer identity can use a separate authentication path. Supplying an Authorization header alongside a Cookie never exempts the Cookie **Session** path from origin checks.

## Consequences

Maintainers can expose public endpoints to a separate browser client without granting access to authenticated data. Credentialed clients must meet both policies and the existing browser Cookie rules. Changes to the allowlists require restarting the API. Object storage has its own CORS configuration.
