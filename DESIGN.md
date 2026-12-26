---
version: alpha
name: Tenson Design System
description: High-contrast, Swiss-editorial enterprise administration and AI Agent design system for Tenson (Admin console, @tenson/ui, and documentation site).
---

# Tenson Design System

## Overview

**Tenson** is an open-source, business-agnostic enterprise RBAC administration and AI Agent foundation. Its visual language pairs **Swiss editorial precision** with **high-density operational clarity**: crisp neutral surfaces, hairline structural borders, restrained typography, and surgical color accents reserved strictly for brand lockups, focus rings, destructive actions, and live status signals.

The design system spans two coordinated surfaces sharing **one unified palette and typography language**:

1. **Admin Console & `@tenson/ui` (`apps/admin`, `packages/ui`)**: An achromatic, matte-neutral operational workspace built on `oklch()` light/dark tokens so enterprise data tables, permission trees, audit diffs, and AI Agent transcripts stay legible over long sessions. Supports runtime white-label overrides (`siteName`, `logoUrl`, `faviconUrl`, `data-brand-primary="blue|emerald"`, `data-brand-radius="compact|rounded"`).
2. **Documentation & Landing Site (`apps/web`)**: Shares the exact same achromatic light/dark neutral surfaces (`#FAFAFA` / `#FFFFFF` light, `#0A0A0A` / `#171717` dark), Obsidian/Alabaster primary CTAs, and Signal Vermilion (`#E8452C`) interactive accent (using WCAG AA text-safe `#C8321C` on light surfaces and `#F2634B` on dark surfaces).

### Brand Mark & Optical Sizing

The **Tenson** mark is a pure-vector dual-channel switch symbol (`viewBox="0 0 64 64"`) with an open upper channel (permissioned core) and a Signal Vermilion (`#E8452C`) locked node on the lower channel (human-in-the-loop governance):

- **Icon Mark** (`@apps/admin/public/favicon.svg`, `@apps/web/public/favicon.svg`): Uses `#0A0A0C` in light mode and `#FFFFFF` in dark mode via `@media (prefers-color-scheme: dark)` driven by host `color-scheme`. Because the dual pills have high visual ink density, size them optically smaller than hollow marks: `24px × 24px` next to `14px` text in the Admin sidebar (horizontally centered at `x = 32px` on the `64px` collapsed rail), and `26px × 26px` desktop (`24px` tablet, `22px` mobile) next to `18px` text in the Web header/footer.
- **Horizontal Wordmark Lockup** (`@apps/admin/public/tenson.svg`, `viewBox="0 0 700 148"`): Pairs the dual-channel mark on the left (`1.22×` cap height, optically centered) with the geometric `Tenson` wordmark on the right. Rendered at `32px` height (`~151px × 32px`) on Auth screens (`@apps/admin/src/components/layout/brand-mark.tsx`) and `220px` width in repository READMEs. Never stretch the solid mark into a towering stacked block above small text.

## Colors

The Admin console uses an achromatic `oklch()` neutral ladder so domain statuses, badges, and data visualizations carry meaning without visual noise. A single **Signal Vermilion** (`#E8452C`) accent anchors the brand mark, while **Destructive Red** signals irreversible actions. Runtime brand presets (`@apps/admin/src/branding.css`) allow downstream deployments to swap `--primary` to enterprise Blue or Emerald without breaking surface contrast.

- **Primary**: Obsidian Ink (`#171717` / `oklch(0.205 0 0)`) in light mode and Soft Alabaster (`#E5E5E5` / `oklch(0.922 0 0)`) in dark mode for primary CTA buttons and active controls.
- **Secondary & Muted**: Neutral Cloud (`#F5F5F5`) in light mode and Charcoal (`#262626`) in dark mode for subtle fills, table headers, and segmented tracks.
- **Brand Signal Accent (`tertiary`)**: Signal Vermilion (`#E8452C`) anchors the Tenson switch lock node, focus rings, active navigation indicators, and architecture diagrams. For body links and small interactive text, use WCAG AA text-safe Deep Vermilion (`#C8321C`, 5.4:1 on white) in light mode and Bright Vermilion (`#F2634B`, 6.7:1 on `#0A0A0A`) in dark mode.
- **Destructive (`error`)**: Crimson Red (`#C81E1E` / `oklch(0.577 0.245 27.325)`) in light mode and Coral Red (`#EF4444` / `oklch(0.704 0.191 22.216)`) in dark mode.

```yaml
colors:
  primary: "#171717"
  on-primary: "#FAFAFA"
  secondary: "#F5F5F5"
  on-secondary: "#171717"
  tertiary: "#E8452C"
  error: "#C81E1E"
  on-error: "#FFFFFF"
  brand-blue: "#1D4ED8"
  brand-emerald: "#047857"
  light:
    surface: "#FFFFFF"
    on-surface: "#0A0A0A"
    surface-subtle: "#FAFAFA"
    surface-muted: "#F5F5F5"
    on-surface-muted: "#595959"
    accent-text: "#C8321C"
  dark:
    background: "#0A0A0A"
    surface: "#171717"
    on-surface: "#FAFAFA"
    surface-muted: "#262626"
    on-surface-muted: "#A3A3A3"
    primary: "#E5E5E5"
    on-primary: "#171717"
    accent-text: "#F2634B"
```

Structural hairline borders (`#E5E5E5` light / `oklch(1 0 0 / 10%)` dark), input strokes (`#E5E5E5` light / `oklch(1 0 0 / 15%)` dark), and focus rings (`#A3A3A3` light / `#737373` dark; `#E8452C` on docs) are defined as CSS custom properties in `@packages/ui/src/styles/globals.css` and `@apps/web/src/styles/app.css`.

## Typography

Tenson supports tri-lingual full-stack localization (`zh-CN`, `en-US`, `ja-JP`) with consistent stroke weight across Latin and CJK scripts (`@packages/ui/src/styles/globals.css`):

- **UI Sans**: `"Inter Variable"` paired with `"Noto Sans SC Variable"` (and `"Noto Sans JP Variable"` first when `:root:lang(ja-JP)` is active so Simplified Chinese notices inside Japanese UI keep uniform weight).
- **Technical Monospace**: `"JetBrains Mono Variable"` (with system monospace fallback) for identifiers, slugs, Cron expressions, trace IDs, permission codes, token counts, and code blocks.
- **Hierarchy**: Restraint over spectacle. Admin page titles stay compact (`20px`–`24px`, semi-bold, tight tracking) so tables, filters, and forms occupy the primary viewport. Tabular numerals (`font-feature-settings: "cv02", "cv03", "cv04", "cv11"`) keep numeric columns aligned.

```yaml
typography:
  headline-display:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 36px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.03em
  headline-lg:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.02em
  headline-md:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: -0.015em
  body-lg:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.6
  body-md:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  label-lg:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.4
  label-md:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.35
  label-sm:
    fontFamily: Inter Variable, Noto Sans SC Variable, sans-serif
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.3
  code-sm:
    fontFamily: JetBrains Mono Variable, ui-monospace, monospace
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
```

## Layout

Tenson uses a **4px base rhythm** (`4px`, `8px`, `12px`, `16px`, `24px`, `32px`) designed for high-information-density enterprise consoles without cramping:

- **Admin Dashboard Shell**: Fixed `56px` (`h-14`) top header bar, collapsible left sidebar (`240px` / `w-60` expanded, `64px` / `w-16` icon rail collapsed), fluid main content pane, and optional right-hand Copilot drawer.
- **Auth Screens**: Vertically centered `448px` (`max-w-md`) form card over a soft tinted canvas (`bg-muted/30`), topped by the `32px`-tall horizontal brand lockup.
- **Documentation Site**: `68px` sticky translucent header (`max-width: 1220px` content wrapper, `46rem` article measure).
- **Fixed-Height Grid Parity**: When a container has an externally constrained height (such as equal-height summary cards) with 3–8 uniform items, fill vertical space using `flex-1 grid auto-rows-fr` to avoid awkward bottom voids. Dynamic or tall lists keep natural row heights inside `<ScrollArea>`.

```yaml
spacing:
  base: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  gutter: 16px
  margin: 24px
  topbar: 56px
  sidebar-expanded: 240px
  sidebar-collapsed: 64px
  auth-card-max: 448px
  docs-header: 68px
  docs-max-width: 1220px
```

## Elevation & Depth

Tenson favors **structural borders over drop shadows**. Hierarchy is communicated primarily through surface value stepping and crisp `1px` hairline borders (`border-border`):

- **Level 0 (Canvas)**: `--background` (`#FFFFFF` light / `#0A0A0A` dark).
- **Level 1 (Workspace Chrome & Cards)**: `--sidebar` / `--card` separated by `1px` borders, zero or whisper-subtle shadow.
- **Level 2 (Interactive Overlays)**: Popovers, select menus, command palettes, dialogs, and sheets use `--popover`, a `1px` border, and restrained diffused shadows to separate floating layers from dense tables.
- **Backdrop Blur**: Used selectively on sticky headers (`backdrop-filter: blur(18px)` on docs) and modal scrims, never on dense form or table bodies.

## Shapes

Corner radii derive mathematically from a single runtime CSS variable `--radius: 0.5rem` (`8px`), which downstream deployments can override via `data-brand-radius="compact"` (`0.375rem` / `6px`) or `data-brand-radius="rounded"` (`0.75rem` / `12px`) in `@apps/admin/src/branding.css`:

- **Micro Elements** (code tags, checkboxes, small badges): `sm` (`4.8px`) or `md` (`6.4px`).
- **Interactive Controls** (buttons, inputs, selects, segmented controls): `lg` (`8px`).
- **Containers & Overlays** (cards, dialogs, sheets, popovers): `xl` (`11.2px`).
- **Pills & Avatars**: `full` (`9999px`).

```yaml
rounded:
  none: 0px
  sm: 5px
  md: 6px
  lg: 8px
  xl: 12px
  full: 9999px
```

## Motion & Micro-interaction

Motion in Tenson is **functional, crisp, and interruptible** — never decorative bounce:

- **Control Feedback (`state-change`)**: `150ms ease-out` for hover color transitions, focus rings, segmented tab indicators, and opacity fades.
- **Layout Transitions (`surface-enter` / `surface-exit`)**: `200ms ease-out` for sidebar width collapse (`w-60` to `w-16`), accordion reveals, and sheet/dialog entrance.
- **Reduced Motion**: Every animated transition must pair with `motion-reduce:transition-none` so users preferring reduced motion see instantaneous state switches.

```yaml
motion:
  state-change:
    duration: 150ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    timingFunction: ease-out
  surface-exit:
    duration: 150ms
    timingFunction: ease-in
```

## Voice & Content Strategy

- **Canonical Domain Glossary**: All UI labels, tooltips, table headers, and documentation strictly follow `@GLOSSARY.md` (**User**, **Session**, **Department**, **Role**, **Permission**, **Data Scope**, **Audit Log**, **Scheduled Job**, **Agent Definition**, **Agent Skill**, **MCP Tool Source**, **Knowledge Base**, **AI Metering**).
- **Business-Facing Clarity**: Avoid leaking internal implementation details (`AES-256-GCM`, `PostgreSQL`, `ltree`, `Redis`, `BullMQ`, `SSE`, internal cache keys) into operator-facing forms, dialogs, and error messages. Reserve infrastructure terminology for dedicated运维/monitoring views or standard input formats (such as Cron expressions).
- **Zero Single-Page Redundancy**: Never repeat the same entity's status, metadata, or read-only summary in both a top header bar and a body card on the same page; pick the single best home for each attribute.
- **Tri-Lingual Parity**: Every visible string is maintained in parallel across `zh-CN`, `en-US`, and `ja-JP`, formatted through the active user's **Locale** and **Time Zone**.

## Components

Core primitives and domain-agnostic blocks live in `@packages/ui/AGENTS.md` and `@packages/ui/src/styles/globals.css`. Admin-level compositions and shell conventions live in `@apps/admin/AGENTS.md`.

- **Brand & Auth Lockup** → `@apps/admin/src/components/layout/brand-mark.tsx` — `brand-sidebar-mark`, `brand-auth-lockup`
- **Action Buttons** → `@packages/ui/src/components/button.tsx` — `button-primary`, `button-secondary`, `button-destructive`
- **Form Fields & Controls** → `@packages/ui/src/components/input.tsx`, `@packages/ui/src/components/segmented-control.tsx` — `input-default`, `segmented-control`; mark nullable required fields exclusively via `<FieldLabel required>` or `<FieldTitle required>`, never manual `*` text.
- **Data Tables & Toolbars** → `@packages/ui/src/blocks/data-table/index.tsx`, `@apps/admin/src/components/table/server-data-table.tsx` — `card-surface`, `table-header`, `table-header-dark`; use `DataTableFacetedFilter` / `DataTableDictionaryFilter` in toolbars (never `<Select>` with `"__all__"` sentinels), and `createActionsColumn` / `DataTableRowActions` with at most 1–2 inline primary actions and secondary/destructive actions folded into `⋯`.
- **Dialogs, Sheets & Scrollable Lists** → `@packages/ui/src/components/dialog.tsx`, `@packages/ui/src/components/scroll-area.tsx` — keep headers and footers pinned while wrapping scrollable bodies, trees, and lists in `<ScrollArea>`.
- **AI Agent Elements** → `@packages/ui/src/ai-elements/chat.tsx`, `@packages/ui/src/ai-elements/confirmation.tsx`, `@packages/ui/src/ai-elements/tool-call.tsx` — structured message streams, human-in-the-loop approval diffs, form interrupts, and sandbox trace cards.

```yaml
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.md}"
  button-primary-dark:
    backgroundColor: "{colors.dark.primary}"
    textColor: "{colors.dark.on-primary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.md}"
  button-brand-blue:
    backgroundColor: "{colors.brand-blue}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.md}"
  button-brand-emerald:
    backgroundColor: "{colors.brand-emerald}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.md}"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.on-secondary}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.md}"
  button-destructive:
    backgroundColor: "{colors.error}"
    textColor: "{colors.on-error}"
    typography: "{typography.label-lg}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.md}"
  signal-dot:
    backgroundColor: "{colors.tertiary}"
    rounded: "{rounded.full}"
    size: 8px
  sidebar-surface:
    backgroundColor: "{colors.light.surface-subtle}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.label-md}"
    width: "{spacing.sidebar-expanded}"
  sidebar-surface-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.label-md}"
    width: "{spacing.sidebar-expanded}"
  card-surface:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.xl}"
    padding: "{spacing.lg}"
  card-surface-dark:
    backgroundColor: "{colors.dark.surface}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.xl}"
    padding: "{spacing.lg}"
  input-default:
    backgroundColor: "{colors.light.surface}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.lg}"
    height: 36px
    padding: "{spacing.sm}"
  table-header:
    backgroundColor: "{colors.light.surface-muted}"
    textColor: "{colors.light.on-surface-muted}"
    typography: "{typography.label-sm}"
    height: 40px
    padding: "{spacing.sm}"
  table-header-dark:
    backgroundColor: "{colors.dark.surface-muted}"
    textColor: "{colors.dark.on-surface-muted}"
    typography: "{typography.label-sm}"
    height: 40px
    padding: "{spacing.sm}"
  docs-header-light:
    backgroundColor: "{colors.light.surface-subtle}"
    textColor: "{colors.light.on-surface}"
    typography: "{typography.label-lg}"
    height: "{spacing.docs-header}"
  docs-header-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.on-surface}"
    typography: "{typography.label-lg}"
    height: "{spacing.docs-header}"
  docs-link-light:
    backgroundColor: "{colors.light.surface-subtle}"
    textColor: "{colors.light.accent-text}"
    typography: "{typography.body-md}"
  docs-link-dark:
    backgroundColor: "{colors.dark.background}"
    textColor: "{colors.dark.accent-text}"
    typography: "{typography.body-md}"
  brand-sidebar-mark:
    size: 24px
  brand-web-mark:
    size: 26px
  brand-auth-lockup:
    height: 32px
```

## Do's and Don'ts

### Do

- **Do** reuse semantic CSS tokens (`bg-background`, `bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`) so light mode, dark mode, and white-label brand presets work automatically.
- **Do** use `SegmentedControl` for 2–4 short, fixed, always-selected peer options, `Select` for 5+ or dynamic/optional choices, `Switch` for booleans, and `Tabs` for content panes.
- **Do** pair every `Checkbox` with an explicit `id` and `<label htmlFor>`, keep `aria-label` on icon-only buttons, and render navigation-styled links with `<Link className={buttonVariants(...)}>`.
- **Do** scale solid geometric brand marks optically smaller (`24px`–`26px`) when paired next to `14px`–`18px` wordmarks, and use the horizontal lockup (`tenson.svg`) on centered auth headers.

### Don't

- **Don't** hardcode raw hex colors or vertical-domain terminology inside `packages/ui` or core system components.
- **Don't** duplicate the same entity's status badges or metadata across a page header strip and body cards.
- **Don't** nest `<Link><Button>`, put `<Select>` with `"__all__"` sentinels inside DataTable toolbars, or manually type `*` in required form labels.
- **Don't** replace hairline borders with heavy drop shadows or stack an oversized solid icon directly over narrow text on compact auth pages.
