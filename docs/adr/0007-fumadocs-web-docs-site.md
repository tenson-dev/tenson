# Fumadocs on TanStack Start for the project website and documentation site (`apps/web`)

We replace the placeholder `apps/web` template with a Fumadocs-powered project website and documentation site built on **TanStack Start + Fumadocs MDX**, configured for static prerendering and built-in client-side static search. This keeps `apps/web` on the exact same Vite, Tailwind CSS v4, React 19, and TanStack Router toolchain as `apps/admin`, avoids introducing a second meta-framework (such as Next.js) into the monorepo, and guarantees zero runtime or build-time coupling to `apps/api`, PostgreSQL, or Redis.

## Considered Options

- **Fumadocs on Next.js**: Mature default Fumadocs host, but introduces Next.js alongside TanStack Start, splits bundler/config/lint conventions (`.next` vs Vite/TanStack), and increases monorepo maintenance cost.
- **Keep custom TanStack Start + `@tenson/ui` markdown setup**: Requires hand-building MDX compilation, sidebar trees, table of contents, static search indexing, code highlighting, and `llms.txt` generation that Fumadocs already provides out of the box.
- **Integrate `fumadocs-openapi` directly into `apps/web`**: Would render interactive API reference pages inside `apps/web`, but would couple `@tenson/web#build` to `@tenson/api#openapi:export`. Rejected for now in favor of linking directly to `apps/api`'s Scalar `/reference` endpoint while keeping `apps/web` independently buildable.

## Consequences

- `apps/web` (`@tenson/web`, port `3002`, `pnpm dev:web`) serves the Simplified Chinese project homepage (`/`) and documentation site (`/docs/*`), plus AI-friendly `/llms.txt` and `/llms-full.txt` outputs.
- `apps/web` uses `fumadocs-ui` + Tailwind CSS v4 independently from `@tenson/ui` so documentation typography and theme variables never clash with the back-office admin UI design system; root `README.md` component-add instructions point to `apps/admin`.
- Generated Fumadocs MDX artifacts (`apps/web/.source/`) are git-ignored and excluded from `oxlint`, `oxfmt`, and `lefthook`, while Turborepo caches `apps/web` builds cleanly without backend service dependencies.
- Production `docker-compose.prod.yml` and Caddy remain scoped to `api` and `admin`; `apps/web` outputs static/prerendered assets ready for standalone hosting (Cloudflare Pages, Vercel, or Nginx).
