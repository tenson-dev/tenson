import { expect, it } from "vitest";

import { compareConfigs } from "../../../src/modules/agent/definitions/service";
import { coreDomainEvents } from "../../../src/modules/domain-events/core";
const config: Parameters<typeof compareConfigs>[0] = {
  systemPrompt: "First\nSecond\n\nLast",
  tools: [],
  delegateAgentSlugs: [],
  maxDelegationDepth: 2,
  maxDelegationsPerRun: 5,
  codeModeEnabled: false,
  stopAfterWrite: null,
  departmentAuditSkill: false,
  skillIds: [5],
  knowledgeBaseIds: [],
  mcpServerIds: [],
  modelConfig: null,
  modelName: null,
  bindingSnapshots: { models: {}, skills: { 5: "Guide" }, knowledgeBases: {}, mcpServers: {} },
};
it("aligns prompt lines independently of structured changes and preserves retired labels", () => {
  const changes = compareConfigs(config, {
    ...config,
    systemPrompt: "First\nInserted\nSecond\n\nLast",
    skillIds: [],
    bindingSnapshots: { ...config.bindingSnapshots, skills: {} },
  });
  expect(changes.fields).toEqual([{ field: "skillIds", before: [5], after: [] }]);
  expect(changes.before.skills[5]).toBe("Guide");
  expect(changes.systemPrompt).toEqual([
    { line: "First", kind: "unchanged" },
    { line: "Inserted", kind: "added" },
    { line: "Second", kind: "unchanged" },
    { line: "", kind: "unchanged" },
    { line: "Last", kind: "unchanged" },
  ]);
  expect(
    compareConfigs(config, { ...config, systemPrompt: "" }).systemPrompt.every(
      (line) => line.kind === "removed",
    ),
  ).toBe(true);
});
it("compares ordered Model Fallback Chains and nullable settings", () => {
  const modelConfig = {
    modelId: "a",
    api: "responses" as const,
    reasoningEffort: null,
    fallbackModelIds: ["b", "c"],
    attemptTimeoutMs: null,
  };
  const before = { ...config, modelConfig };
  expect(compareConfigs(before, structuredClone(before)).fields).toEqual([]);
  const changes = compareConfigs(before, {
    ...before,
    stopAfterWrite: false,
    modelConfig: { ...modelConfig, fallbackModelIds: ["c", "b"] },
  });
  expect(changes.fields.map((c) => c.field).sort()).toEqual(["modelConfig", "stopAfterWrite"]);
});
it.each(["agent.definition.published", "agent.definition.rolled_back"])(
  "rejects sensitive %s payloads",
  (type) => {
    const schema = coreDomainEvents.find((e) => e.type === type)!.payloadSchema;
    const payload = {
      actorId: "actor",
      definitionId: 1,
      slug: "test",
      versionNumber: 3,
      rolledBackFromVersion: type.endsWith("published") ? null : 1,
    };
    expect(schema.safeParse(payload).success).toBe(true);
    expect(schema.safeParse({ ...payload, systemPrompt: "private" }).success).toBe(false);
  },
);
