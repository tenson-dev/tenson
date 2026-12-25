# Refreshing Tenson Showcase Visuals (`docs/assets/`)

Load this guide only when Stage 6 is needed (major UI updates, new headline features, or explicit request to refresh screenshots, demo GIF, or GitHub Social Preview).

## 1. Environment Isolation (Protect Local Dev Data)

Always isolate showcase data from the developer's daily database:

- Create a dedicated PostgreSQL database `tenson_showcase` with extensions `ltree`, `pg_trgm`, and `vector`.
- Use an isolated Redis DB index (e.g., `REDIS_URL=redis://:redis_dev_password@localhost:6379/3`) and flush only that index before seeding.
- Put temporary seed, scripted-API, capture, and encoding scripts in `/tmp/tenson-showcase/` so zero throwaway code enters the Git worktree.

## 2. Clean Enterprise Showcase Data Rules

Keep showcase data visually crisp and free of placeholder noise (`测试`, `test`, `12345`):

- **Organization & Users (`/system/users`)**: Keep **10 users total** across a realistic multi-level `ltree` tree (root group + R&D center + 3 sub-departments + product/compliance/security) so all 10 rows and the pagination bar fit inside one `1600×960` viewport with zero half-cut bottom row. Include one active contractor (`lin.contractor`) for the live Copilot HITL deactivation demo and one already-disabled former contractor.
- **Roles (`/system/roles`)**: Seed roles spanning all **five Data Scope levels** (`ALL`, `DEPT_AND_CHILD`, `CUSTOM`, `DEPT`, `SELF`).
- **AI Metering (`/agent/metering`)**: Generate realistic daily usage across **all 30 days** (with natural weekday/weekend cadence and gentle upward trend across 3 departments) so the 30-day area chart is full from left to right. Seed **4 quota rules** covering all four scopes (`global`, `dept`, `user`, `agent`) so the quota table shows every scope unobstructed without opening a dropdown menu.
- **Scripted HITL Copilot API**: Boot `startApiProcess` with a scripted `FakeResponseStep` streaming adapter (`@tenson/agent/testing`) and `stopAfterWrite: false` on the showcase Copilot definition so a single live turn demonstrates:
  1. Scoped lookup of `@lin.contractor`,
  2. Real interactive `requestUserStatus` form + `updateUserStatus` HITL approval card,
  3. Real execution revoking sessions and returning a clickable Audit Log `interruptId` link.

## 3. Capture & Encoding Conventions (`ego-browser` + `ffmpeg`)

Run `ego-browser skill` first if browser automation is invoked. Follow these verified settings:

- **Sign-in**: Authenticate on `http://localhost:3000/login` via same-origin `fetch("/api/auth/sign-in", ...)` inside `page.evaluate` (avoids browser autofill appending onto `page.fill` and causing `adminadmin` 401 noise).
- **Hydration guard**: Before clicking any interactive control after `page.goto()` under Vite dev SSR, poll until the target DOM node exposes a `__reactProps$` / `__reactFiber$` key.
- **Retina screenshots (`3200×1920`)**: Set viewport `1600×960` with `deviceScaleFactor: 2` via `Emulation.setDeviceMetricsOverride`, then capture via `page.cdp("Page.captureScreenshot", { format: "png", fromSurface: true })` (gives true 2× Retina PNGs and enough horizontal width so the sidebar, department tree, emails, and phone `查看` buttons never clip).
- **Live HITL screencast → GIF (`docs/assets/demo-copilot-hitl.gif`)**:
  - Capture via `Page.startScreencast` (`format: "png"`, `everyNthFrame: 1`, `maxWidth: 1440`, `maxHeight: 864`), acknowledging each frame with `Page.screencastFrameAck`.
  - **Sort frames stably by `timestamp` ascending** before sampling (Chromium CDP can emit adjacent compositor frames ~10ms out of order).
  - Encode with `ffmpeg` (`1280` wide, `12 fps`, `palettegen=max_colors=256:stats_mode=full` + `paletteuse=dither=none:diff_mode=rectangle`, `-gifflags +offsetting+transdiff`, `-loop 0`). Target `<= 1 MB` (typically ~300 KB for 25s).
- **GitHub Social Preview (`docs/assets/social-preview.png`)**:
  - Follow `DESIGN.md` strictly (matte `#FAFAFA`, `#E5E5E5` hairline grid, `#E8452C` Signal Vermilion accent, inline `apps/admin/public/tenson.svg`, Inter typography, framed real HITL screenshot).
  - Render via `Page.captureScreenshot` at exact `1280×640` (`deviceScaleFactor: 1`).

## 4. Visual QA Gate Before Committing

Inspect every PNG and at least 3 extracted GIF key frames (typing start, HITL approval card, completed audit summary) visually:

1. Zero horizontal text clipping, zero half-cut bottom rows, zero floating menus obscuring table columns.
2. 30-day metering chart populated across the entire X-axis; all 4 quota scopes visible.
3. All 5 Data Scope levels visible in dark mode; amber HITL card and approval ID legible.
4. Embed updated assets consistently across `README.md`, `README.en.md`, and `README.ja.md`, then verify with `pnpm exec oxfmt --check README*.md` and `pnpm architecture:check`.
