import { describe, expect, it } from "vitest";

import { maskRetrieval } from "../../src/modules/agent/runs/evidence";
import { buildEpochMsDateRange, buildPhoenixTraceUrl } from "../../src/modules/agent/runs/service";

describe("agent runs service helpers", () => {
  it("builds safe Phoenix trace URLs and ignores invalid or credential-bearing URLs", () => {
    expect(buildPhoenixTraceUrl("https://phoenix.example.com", "abc123")).toBe(
      "https://phoenix.example.com/traces/abc123",
    );
    expect(buildPhoenixTraceUrl("https://phoenix.example.com/v1/traces/", "a/b")).toBe(
      "https://phoenix.example.com/traces/a%2Fb",
    );
    expect(buildPhoenixTraceUrl("https://user:secret@phoenix.example.com", "abc")).toBeNull();
    expect(buildPhoenixTraceUrl("javascript:alert(1)", "abc")).toBeNull();
    expect(buildPhoenixTraceUrl(undefined, "abc")).toBeNull();
    expect(buildPhoenixTraceUrl("https://phoenix.example.com", null)).toBeNull();
  });

  it("handles date-only and ISO timestamp inputs without throwing", () => {
    expect(
      buildEpochMsDateRange({ startAt: "2026-06-16", endAt: "2026-06-16" }, "Asia/Shanghai"),
    ).toBeDefined();
    expect(
      buildEpochMsDateRange(
        { startAt: "2026-06-16T00:00:00Z", endBefore: "2026-06-17T00:00:00Z" },
        "UTC",
      ),
    ).toBeDefined();
    expect(buildEpochMsDateRange({}, "UTC")).toBeUndefined();
  });
});

it.each([
  [false, [], true],
  [false, [2], true],
  [false, [1], false],
  [true, [], false],
] as const)(
  "masks only the excerpt for Super Admin=%s with accessible IDs %j",
  (isSuperAdmin, ids, excerptRedacted) => {
    const location = { unit: "page", start: 1, end: 2 };
    const row = {
      runId: "run",
      createdAt: new Date(),
      sequence: 1,
      toolCallId: "call",
      agentSlug: "reader",
      definitionVersionNumber: 2,
      delegationPath: ["reader"],
      knowledgeBaseId: 1,
      knowledgeBaseName: "Source",
      documentId: 2,
      documentName: "Doc",
      sectionId: 3,
      headingPath: ["Heading"],
      ordinal: 1,
      location,
      hybridScore: 0.7,
      rerankScore: null,
      rerankStatus: "disabled",
      excerpt: "restricted",
    };
    const result = maskRetrieval(row, { isSuperAdmin }, new Set(ids));
    expect(result).toMatchObject({
      location,
      headingPath: row.headingPath,
      documentName: row.documentName,
      hybridScore: row.hybridScore,
      excerptRedacted,
      excerpt: excerptRedacted ? null : row.excerpt,
    });
    if (excerptRedacted) expect(JSON.stringify(result)).not.toContain("restricted");
  },
);
