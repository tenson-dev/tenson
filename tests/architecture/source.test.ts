import { describe, expect, it } from "vitest";

import { checkSource, sourceFiles } from "./source";

describe("Standard library and test utilities", () => {
  it.each([
    ["apps/api/src/job.ts", "new Promise(done => setTimeout(done, 25))", "node:timers/promises"],
    [
      "apps/admin/tests/job.ts",
      "new Promise<void>(r => { setTimeout(r, ms); })",
      "node:timers/promises",
    ],
    ["packages/ui/tests/state.ts", "new Promise(r => { release = r; })", "Promise.withResolvers"],
    [
      "apps/api/src/job.ts",
      "new Promise((ok, fail) => { done = ok; stop = fail; })",
      "Promise.withResolvers",
    ],
    [
      "apps/admin/server.mjs",
      "resolve(process.argv[1]) === fileURLToPath(import.meta.url)",
      "import.meta.main",
    ],
    [
      "tooling/check.ts",
      "import.meta.url === pathToFileURL(process.argv[1]).href",
      "import.meta.main",
    ],
    ["tooling/plop/wiring.ts", "const end = node.getEnd() - 1", "ts-morph"],
    [
      "apps/admin/tests/components/a.test.tsx",
      'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text)',
      "Testing Library",
    ],
    [
      "packages/ui/tests/a.ts",
      'Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, text)',
      "Testing Library",
    ],
  ])("reports the replacement for %s — %s", (file, code, replacement) => {
    expect(checkSource(file, code)).toEqual([expect.stringContaining(replacement)]);
  });

  it("allows timers in browser code, cancellable waits and callbacks with their own work", () => {
    expect(
      checkSource("packages/ui/src/button.tsx", "new Promise(r => setTimeout(r, 10))"),
    ).toEqual([]);
    expect(
      checkSource(
        "apps/api/src/job.ts",
        `
      new Promise(r => { const timer = setTimeout(r, 10); onCancel(timer); });
      new Promise(r => setTimeout(r, 10, value));
      new Promise(r => { release = r; start(); });
      new Promise(r => listen(r));
      const { promise, resolve } = Promise.withResolvers();
      if (import.meta.main) run(process.argv[1]);
      const script = new URL("./job.js", import.meta.url);
    `,
      ),
    ).toEqual([]);
    expect(checkSource("tooling/plop/schema-parser.ts", "const end = node.getEnd() - 1")).toEqual(
      [],
    );
    expect(
      checkSource(
        "packages/ui/tests/a.ts",
        'Object.getOwnPropertyDescriptor(model, "value")?.set?.call(model, text)',
      ),
    ).toEqual([]);
  });

  it.each([
    ["apps/api/tests/support/sse.ts", 'buffer.indexOf("\\n\\n")', "eventsource-parser"],
    [
      "apps/admin/tests/components/attachments/field.test.tsx",
      'vi.stubGlobal("fetch", mock)',
      "MSW",
    ],
    ["apps/admin/tests/components/import-dialog.test.tsx", 'vi.stubGlobal("fetch", mock)', "MSW"],
    ["apps/admin/tests/components/system/files.test.tsx", 'vi.stubGlobal("fetch", mock)', "MSW"],
    [
      "apps/admin/tests/components/unsaved-changes.test.tsx",
      'vi.stubGlobal("confirm", mock)',
      "ConfirmDialog",
    ],
    ["apps/admin/src/routes/example.tsx", 'formatDateTime(value).split(" ")', "formatDateTime"],
    [
      "apps/admin/src/routes/example.tsx",
      'const label = formatDateTime(value); label.split(" ")',
      "formatDateTime",
    ],
    ["tooling/plop/naming.ts", 'word.endsWith("ies")', "pluralize"],
  ])("checks the convention specific to %s — %s", (file, code, replacement) => {
    expect(checkSource(file, code)).toEqual([expect.stringContaining(replacement)]);
  });

  it("allows unrelated text parsing and isolated mocks", () => {
    expect(
      checkSource(
        "apps/admin/src/page.tsx",
        'const name = title(); name.split(" "); formatDateTime(date, "pp")',
      ),
    ).toEqual([]);
    expect(
      checkSource("apps/admin/tests/lib/client.test.ts", 'vi.stubGlobal("fetch", mock)'),
    ).toEqual([]);
    expect(
      checkSource(
        "apps/admin/tests/components/system/files.test.tsx",
        'vi.stubGlobal("XMLHttpRequest", mock)',
      ),
    ).toEqual([]);
    expect(checkSource("apps/api/tests/support/sse.ts", 'message.data.split("\\n")')).toEqual([]);
  });
});

describe("Workspace source boundaries", () => {
  it("allows Agent activities and MCP in API but not in the browser", () => {
    const activities = 'import { summarize } from "@tenson/agent/activities"';
    expect(checkSource("apps/api/src/job.ts", activities)).toEqual([]);
    expect(checkSource("apps/admin/src/page.tsx", activities)).toEqual([
      expect.stringContaining("client 和 ui"),
    ]);

    const mcp = 'import { discoverMcpTools } from "@tenson/agent/mcp"';
    expect(checkSource("apps/api/src/mcp.ts", mcp)).toEqual([]);
    expect(checkSource("apps/admin/src/page.tsx", mcp)).toEqual([
      expect.stringContaining("client 和 ui"),
    ]);
    expect(checkSource("apps/admin/src/page.tsx", 'import "@tanstack/ai-mcp"')).toEqual([
      expect.stringContaining("packages/agent"),
    ]);
  });

  it("enforces library ownership on imports including subpaths and tooling", () => {
    const mocks = 'import "msw/node"; import("@testing-library/react");';
    expect(checkSource("apps/admin/src/probe.ts", mocks)).toHaveLength(2);
    expect(checkSource("apps/admin/tests/probe.ts", mocks)).toEqual([]);
    expect(checkSource("tooling/check.ts", 'import "ts-morph"')).toHaveLength(1);
    expect(checkSource("tooling/plop/wiring.ts", 'import "ts-morph"')).toEqual([]);
    expect(checkSource("tooling/plop/wiring.ts", mocks)).toHaveLength(2);
    expect(checkSource("tooling/tests/probe.ts", mocks)).toEqual([]);
    expect(checkSource("packages/ui/src/probe.ts", 'import "use-debounce"')).toHaveLength(1);
  });

  it("checks static imports, type references, re-exports and literal lazy imports", () => {
    const problems = checkSource(
      "apps/admin/src/probe.ts",
      `
      import type { Database } from "@tenson/db";
      export * from "../../../packages/shared/src/index";
      type T = import("@tenson/db/schema").RoleRow;
      const load = () => import("../../api/src/app");
      const client = require("@tenson/api-client/src/index");
      // import "@tenson/db"
      export { createApiClient } from "@tenson/api-client";
    `,
    );
    expect(problems).toHaveLength(5);
    expect(
      checkSource(
        "apps/api/src/test.ts",
        'import "@tenson/agent/testing"; import "../tests/support/harness"',
      ),
    ).toHaveLength(2);
    expect(checkSource("apps/api/tests/example.ts", 'import "@tenson/agent/testing"')).toEqual([]);
    expect(
      checkSource(
        "apps/api/src/task.ts",
        'import {migrate} from "drizzle-orm/node-postgres/migrator"',
      ),
    ).toHaveLength(1);
    expect(
      checkSource("apps/api/src/probe.ts", 'import("@tenson/ui/components/button")'),
    ).toHaveLength(1);
    expect(
      checkSource("packages/shared/src/tool.ts", 'import "node:path"; import "zod"'),
    ).toHaveLength(1);
    expect(
      checkSource("packages/db/src/client.ts", 'import "@tenson/shared/settings"; import "pg"'),
    ).toEqual([]);
    expect(
      checkSource("apps/admin/src/probe.ts", 'import "@tenson/ui/blocks/../src/internal"'),
    ).toHaveLength(1);
  });

  it("uses public UI exports and the Admin source alias in tests", () => {
    expect(
      checkSource(
        "packages/ui/tests/a.ts",
        'import "../src/lib/locale"; import "@tenson/ui/lib/locale"',
      ),
    ).toHaveLength(1);
    expect(
      checkSource(
        "apps/admin/tests/a.ts",
        'import "../src/lib/layout/menu"; import "@/lib/layout/menu"',
      ),
    ).toHaveLength(1);
  });

  it("uses each Locale's own catalog", () => {
    expect(
      checkSource(
        "apps/api/src/i18n/messages/en-US/index.ts",
        'import shared from "@tenson/shared/i18n/messages/zh-CN"',
      ),
    ).toHaveLength(1);
  });

  it("diagnoses Tailwind classes without matching ordinary text or other radius utilities", () => {
    const file = "apps/admin/src/Example.tsx";
    expect(
      checkSource(
        file,
        '<div className={cn("p-2 sm:rounded-3xl", open && "has-[data-disabled]:opacity-50")} />',
      ),
    ).toHaveLength(2);
    expect(
      checkSource(file, '<div title="rounded-2xl" className="rounded-xl rounded-full" />'),
    ).toEqual([]);
    expect(
      checkSource(
        "packages/ui/src/Button.tsx",
        '<div className="has-[data-disabled]:opacity-50" />',
      ),
    ).toHaveLength(1);
  });

  it("forbids hardcoded Unicode UI icon glyphs in JSX content", () => {
    expect(
      checkSource("apps/admin/src/Tree.tsx", '<button>{open ? "▾" : "▸"}<span>└</span></button>'),
    ).toHaveLength(3);
    expect(
      checkSource("packages/ui/src/Tree.tsx", '<button aria-label="▸"><span>→</span></button>'),
    ).toEqual([]);
  });

  it(
    "checks production and test imports against the workspace manifests",
    { timeout: 30_000 },
    () => {
      expect(sourceFiles().flatMap(({ file, text }) => checkSource(file, text))).toEqual([]);
    },
  );
});
