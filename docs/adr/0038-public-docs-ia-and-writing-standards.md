# Public documentation architecture and writing standards

Tenson publishes task-oriented documentation for downstream developers and self-hosting operators. Technical evaluators use the overview and architecture pages. Public guides explain behavior, constraints and supported extension points. Contributor CI and testing instructions belong in `CONTRIBUTING.md`. Administrative click-through manuals, manual QA scripts, private Redis key patterns and internal queue or class names stay outside the public guides.

The target structure has 29 pages per language across six groups. Getting Started stays at the documentation root. Core Platform, AI Agent, Developer Guides, Self-Hosting & Operations and Reference use `platform/`, `ai-agent/`, `guides/`, `deployment/` and `reference/` respectively. The two levels are section and page. Phase 1 retains all 31 existing routes per language. Phase 2 moves content and publishes permanent redirects for old URLs through `apps/web/public/_redirects` in the same release.

Each locale uses natural domain terms with the meanings defined in `GLOSSARY.md`. Chinese prose introduces specialized English terms and acronyms once. Overview, concept and guide, operations, and reference pages use shared Fumadocs components and the site's Swiss Editorial theme. Screenshots have captions and alternative text. Baseline pages omit release badges.

## Considered Options

- A flat directory keeps URLs short but makes related pages harder to identify outside the sidebar.
- A deep hierarchy mirrors the source tree but ties public links to internal refactoring.
- Repeating bold English glossary labels in localized sentences helps literal matching at the expense of readability.
- Combining contributor workflows and operator instructions makes it difficult to tell which steps a deployment requires.

## Consequences

- Authors verify examples against current exports and deployment files, then check localized terminology and links. The writing rules and Chinese glossary live in `apps/web/AGENTS.md`.
- Components must preserve meaningful content in static HTML, search and Markdown exports. Screenshots must resolve under the configured site prefix in both themes.
- The migration must update navigation, inbound anchors, canonical links and machine-readable indexes in all three languages. Self-hosted servers that ignore `_redirects` need equivalent redirect rules.
