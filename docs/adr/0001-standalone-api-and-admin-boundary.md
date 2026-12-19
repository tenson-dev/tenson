# Standalone Hono API separated from TanStack Start admin shell

Although TanStack Start supports Server Functions, we keep `apps/admin` as a pure UI and routing shell that never imports the database or server-side auth packages directly, and isolate persistence, native Cookie Session authentication backed by PostgreSQL, RBAC enforcement, and background workers inside a standalone Hono service (`apps/api`). This keeps the backend reusable by future mobile or mini-program clients, prevents server secrets and drivers from leaking into browser bundles, and gives BullMQ workers and database pools an independent runtime lifecycle.

## Considered Options

- **TanStack Start full-stack Server Functions (direct DB access)**: Simpler initial setup, but couples data access to the web frontend runtime and forces duplicating endpoints once non-web clients arrive.
- **Keep admin inside existing `apps/web`**: Rejected so `apps/web` remains a separate public website and documentation app (`@tenson/web`, see ADR-0007) while `apps/admin` (`@tenson/admin`) owns the dedicated RBAC back-office experience.

## Consequences

- `apps/admin` SSR loaders forward request cookies to `apps/api` over HTTP rather than querying PostgreSQL directly.
- Same-origin request routing (`/api/*`, `/doc`, `/reference*` -> `apps/api`; rest -> `apps/admin`) is preserved without CORS friction in both environments through distinct mechanisms:
  - **Local development**: Vite's built-in `server.proxy` on `http://localhost:3000` forwards API/doc requests directly to `127.0.0.1:3001` (keeping `Host: localhost:3000` + `X-Forwarded-*`), while Docker Compose runs only local backing stores (PostgreSQL, Redis, RustFS) bound to loopback (`docker-compose.override.yml`).
  - **Production**: `docker-compose.prod.yml` runs Caddy (`docker/caddy/Caddyfile.prod`) as the edge reverse proxy with automatic HTTPS and unbuffered SSE streaming while keeping PostgreSQL, Redis, and RustFS strictly private on the internal Docker network.
