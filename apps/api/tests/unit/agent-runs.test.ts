import { hash } from "node:crypto";

import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { maskRetrieval } from "../../src/modules/agent/runs/evidence";
import { buildRunBundle, renderRunReport } from "../../src/modules/agent/runs/export";
import type { AgentRunDetailDto } from "../../src/modules/agent/runs/schema";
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

  it("delegates calendar-day bounds to PostgreSQL AT TIME ZONE and preserves explicit UTC instants", () => {
    expect(
      new PgDialect().sqlToQuery(
        buildEpochMsDateRange({ startAt: "2026-06-16", endAt: "2026-06-16" }, "Asia/Shanghai")!,
      ),
    ).toMatchObject({
      sql: expect.stringMatching(/at time zone \$3.*at time zone \$6/iu),
      params: ["2026-06-16", 0, "Asia/Shanghai", "2026-06-16", 1, "Asia/Shanghai"],
    });
    expect(
      new PgDialect().sqlToQuery(
        buildEpochMsDateRange(
          { startAt: "2026-06-16T00:00:00Z", endBefore: "2026-06-17T00:00:00Z" },
          "UTC",
        )!,
      ),
    ).toMatchObject({
      sql: expect.stringMatching(/>= \$1.*< \$2/u),
      params: [Date.parse("2026-06-16T00:00:00Z"), Date.parse("2026-06-17T00:00:00Z")],
    });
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
    expect(JSON.stringify(result).includes(row.excerpt)).toBe(!excerptRedacted);
  },
);

describe("Run Evidence attachments", () => {
  const startedAt = "2026-12-18T00:00:00.000Z";
  const detail: AgentRunDetailDto = {
    runId: "pause",
    threadId: "thread",
    threadDeleted: true,
    parentRunId: null,
    agentId: "copilot",
    userId: "u",
    userName: null,
    username: null,
    userArchived: false,
    deptId: null,
    deptName: null,
    automationId: null,
    automationName: null,
    triggerType: null,
    skipDelivery: false,
    deliveryResults: [],
    status: "interrupted",
    startedAt,
    finishedAt: null,
    durationMs: null,
    traceId: null,
    traceUrl: "private URL",
    definitionId: 1,
    definitionVersionId: 2,
    definitionVersionNumber: 2,
    interruptCount: 0,
    pendingInterruptCount: 0,
    approvedInterruptCount: 0,
    rejectedInterruptCount: 0,
    cancelledInterruptCount: 0,
    chain: [],
    interrupts: [],
    retrievals: [],
    sandboxExecutions: [],
    authzSnapshot: {
      userId: "u",
      deptName: null,
      deptId: null,
      roleCodes: ["audit"],
      isSuperAdmin: false,
      dataScopes: [],
      authChannel: "api_key",
      automationId: null,
      apiKeyScoped: true,
      apiKeyId: "private key ID",
      permissionCount: 3,
    },
    toolCalls: [
      {
        agentSlug: "reader",
        definitionVersionNumber: 4,
        delegationPath: ["review", "reader"],
        toolCallId: "call",
        sequence: 1,
        toolName: "lookup\n# forged heading",
        kind: "mcp",
        riskLevel: "read",
        status: "completed",
        durationMs: 14,
        fromCache: true,
        argsSummary: { password: "private password" },
        argsTruncated: false,
        argsOriginalBytes: 28,
        outputSummary: { nested: { token: "private token" } },
        outputTruncated: true,
        outputOriginalBytes: 5000,
        interruptId: null,
        errorCode: null,
        errorMessage: null,
      },
    ],
  };

  it("hashes only the final allowlisted, redacted runs", () => {
    const bundle = buildRunBundle(detail.runId, [detail]);
    const json = JSON.stringify(bundle.runs);
    expect(bundle.meta.sha256).toBe(hash("sha256", json));
    expect(bundle.meta.sha256).toBe(
      buildRunBundle(detail.runId, [{ ...detail, userName: "changed" }]).meta.sha256,
    );
    expect(bundle.runs[0]).toMatchObject({
      authzSnapshot: { scopeNarrowed: true },
      toolCalls: [
        {
          argsSummary: { password: "[REDACTED]" },
          outputSummary: { nested: { token: "[REDACTED]" } },
        },
      ],
    });
    expect(json).not.toMatch(/private|threadTitle|traceUrl|apiKeyId/);
  });

  it("keeps untrusted text inside Markdown literals and preserves nested execution markers", () => {
    const report = renderRunReport(buildRunBundle(detail.runId, [detail]), "en-US");
    for (const text of [
      "Authorization Snapshot",
      "audit",
      "review",
      "reader",
      "v4",
      "Cache hit",
      "5000",
      "[REDACTED]",
    ])
      expect(report).toContain(text);
    expect(report).not.toMatch(/private|^# forged/m);
  });
});
