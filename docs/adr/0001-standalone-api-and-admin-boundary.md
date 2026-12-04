# Standalone Hono API separated from TanStack Start admin shell

Although TanStack Start supports Server Functions, we keep `apps/admin` as a pure UI and routing shell that never imports the database or server-side auth packages directly, and isolate all persistence, Redis sessions, RBAC enforcement, and background workers inside a standalone Hono service (`apps/api`) fronted by a same-origin reverse proxy (Caddy). This keeps the backend reusable by future mobile or mini-program clients, prevents server secrets and drivers from leaking into browser bundles, and gives BullMQ workers and database pools an independent runtime lifecycle.

## Considered Options

- **TanStack Start full-stack Server Functions (direct DB access)**: Simpler initial setup, but couples data access to the web frontend runtime and forces duplicating endpoints once non-web clients arrive.
- **Keep admin inside existing `apps/web`**: Rejected so `apps/web` remains untouched while `apps/admin` owns the dedicated RBAC back-office experience.

## Consequences

- `apps/admin` SSR loaders forward request cookies to `apps/api` over HTTP rather than querying PostgreSQL directly.
- Same-origin reverse proxying (`/api/*` -> `apps/api`, rest -> `apps/admin`) is required in both local development and production to avoid cross-site cookie and CORS friction.
