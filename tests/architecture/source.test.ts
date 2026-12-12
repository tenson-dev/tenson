import { describe, expect, it } from "vitest";

import { checkSource, sourceFiles } from "./source";

describe("Workspace source boundaries", () => {
  it("checks static imports, type references, re-exports and literal lazy imports", () => {
    const problems = checkSource(
      "apps/admin/src/probe.ts",
      `
      import type { Database } from "@workspace/db";
      export * from "../../../packages/shared/src/index";
      type T = import("@workspace/db/schema").RoleRow;
      const load = () => import("../../api/src/app");
      const client = require("@workspace/api-client/src/index");
      // import "@workspace/db"
      export { createApiClient } from "@workspace/api-client";
    `,
    );
    expect(problems).toHaveLength(5);
    expect(
      checkSource(
        "apps/api/src/test.ts",
        'import "@workspace/db/testing"; import "../tests/support/harness"',
      ),
    ).toHaveLength(2);
    expect(checkSource("apps/api/tests/example.ts", 'import "@workspace/db/testing"')).toEqual([]);
    expect(
      checkSource(
        "apps/api/src/task.ts",
        'import {migrate} from "drizzle-orm/node-postgres/migrator"',
      ),
    ).toHaveLength(1);
    expect(
      checkSource("apps/web/src/page.ts", 'import("@workspace/ui/components/button")'),
    ).toHaveLength(1);
    expect(
      checkSource("packages/shared/src/tool.ts", 'import "node:path"; import "zod"'),
    ).toHaveLength(1);
    expect(
      checkSource("packages/db/src/client.ts", 'import "@workspace/shared/settings"; import "pg"'),
    ).toEqual([]);
    expect(
      checkSource("apps/admin/src/probe.ts", 'import "@workspace/ui/blocks/../src/internal"'),
    ).toHaveLength(1);
  });

  it("uses public UI exports and the Admin source alias in tests", () => {
    expect(
      checkSource(
        "packages/ui/tests/a.ts",
        'import "../src/lib/locale"; import "@workspace/ui/lib/locale"',
      ),
    ).toHaveLength(1);
    expect(
      checkSource("apps/admin/tests/a.ts", 'import "../src/lib/menu"; import "@/lib/menu"'),
    ).toHaveLength(1);
  });

  it("uses each Locale's own catalog", () => {
    expect(
      checkSource(
        "apps/api/src/i18n/messages/en-US/index.ts",
        'import shared from "@workspace/shared/i18n/messages/zh-CN"',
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

  it(
    "checks production and test imports against the workspace manifests",
    { timeout: 30_000 },
    () => {
      expect(sourceFiles().flatMap(({ file, text }) => checkSource(file, text))).toEqual([]);
    },
  );
});
