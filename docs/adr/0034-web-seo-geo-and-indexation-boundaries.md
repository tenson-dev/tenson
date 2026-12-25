# Public SEO/GEO surface and cross-app indexation boundaries

`apps/web` (`https://tenson.dev`) is the sole public indexable surface for both Search Engine Optimization (SEO) and Generative Engine Optimization (GEO). `apps/admin` and `apps/api` unconditionally emit non-indexable directives (`robots.txt` `Disallow: /`, `X-Robots-Tag: noindex, nofollow`, and `<meta name="robots" content="noindex, nofollow">` in `apps/admin`) so self-hosted back-office login screens and API schemas are never indexed—even when an operator sets `OPENAPI_PUBLIC=true` on `apps/api`.

To preserve existing URLs under `hideLocale: "default-locale"`, root `/` continues serving `zh-CN`, while `hreflang="x-default"` resolves to `/en-US` for unmatched international search traffic. Root `/llms.txt` follows the `llmstxt.org` structure with an English/bilingual summary and explicit cross-links to `/en-US/llms.txt`, `/ja-JP/llms.txt`, and `/llms-full.txt`, and all `llms*.txt` / `.md` outputs use absolute canonical URLs derived from `VITE_SITE_URL` and `VITE_BASE_PATH`.

`apps/web` openly permits AI search, citation, and training crawlers in a dynamically generated `/robots.txt` that declares the canonical `Sitemap:` and disallows only internal machine endpoints (`/api/search`, `/__tsr/`). HTML pages carry canonical links, Open Graph and Twitter Cards, Schema.org JSON-LD (`Organization`, `WebSite`, `SoftwareApplication`, `TechArticle`, `BreadcrumbList`), and `<link rel="alternate" type="text/markdown">` discovery links, while `.md` and `/llms*.txt` responses serve `text/markdown` / `text/plain` headers paired with `X-Robots-Tag: noindex` so raw Markdown serves LLM agents directly without competing against canonical HTML pages in search results.

Social previews use three committed static 1200×630 trilingual Open Graph images under `apps/web/public/og/` to keep static builds zero-dependency. `<lastmod>` in `/sitemap.xml` and `dateModified` in `TechArticle` read per-file Git commit timestamps (with optional frontmatter `lastModified` override) only when full Git history is available, omitting timestamps automatically in shallow clones rather than emitting uniform deploy dates. `apps/web` remains strictly zero-tracker (no third-party analytics scripts; webmaster verification uses DNS TXT records).

## Considered Options

- **Keep `hreflang="x-default"` on `/` (`zh-CN`) and a Chinese-only root `/llms.txt`**: Simpler, but penalizes unmatched international search users and English-first LLM agents that fetch `/llms.txt` at the domain root.
- **Block AI training crawlers (`GPTBot`, `ClaudeBot`, `Google-Extended`, `CCBot`)**: Restricts model recall for an MIT-licensed open-source foundation whose goal is accurate code and architecture citation across coding agents and AI search engines.
- **Allow search engines to index `.md` and `/llms*.txt` endpoints**: Risks raw Markdown files appearing in traditional SERPs and diluting ranking equity for the canonical HTML documentation pages.
- **Generate per-page OG PNGs at build time (`satori` + `@resvg/resvg-js`)**: Produces page-specific social cards, but adds native rendering/font dependencies and heavier build output across 96+ pages; deferred unless per-page social distribution becomes a primary channel.
- **Unconditional Git `<lastmod>` or mandatory manual `lastModified` frontmatter**: Shallow clones on Cloudflare Pages collapse Git timestamps into a single noisy deploy date, while manually maintained dates drift.
- **Allow `OPENAPI_PUBLIC=true` to make `/doc` and `/reference` indexable**: Conflates unauthenticated internal API browsing with public search-engine exposure.

## Consequences

- `apps/web` remains 100% static and zero-tracker, with build-time tests enforcing canonicals, `x-default` (`/en-US`), OG/Twitter tags, JSON-LD graphs, dynamic `robots.txt`, `sitemap.xml`, `llms.txt` absolute links, `_headers` directives, and DOM crawlability (link-based locale switcher and prerendered docs directory).
- `apps/admin` (SSR HTML shell, `server.mjs`, `public/robots.txt`, `docker/caddy/Caddyfile.prod`) and `apps/api` stay blocked from search indexing by default in production deployments.
- Cloudflare Pages deployments with default shallow clones omit `<lastmod>` cleanly; operators who want `<lastmod>` populated can unshallow Git history in their build command.
- This supersedes ADR-0007’s build caching decision for `@tenson/web#build` only. Turborepo cannot detect changes in Git history when the source files stay the same. Rebuilding ensures that `<lastmod>` and `dateModified` reflect the history available at build time.
- `GLOSSARY.md` is unchanged because SEO/GEO web protocols are generic standards outside Tenson's domain vocabulary.
