import { expect } from "vitest";

import type { DefinitionFields } from "../../src/modules/agent/definitions/route";
import type { TestSession } from "./harness";

const path = "/api/agents/definitions";
export async function publishSettings(
  session: TestSession,
  changes: Partial<DefinitionFields>,
  slug = "copilot",
) {
  const rows = (await (await session.request(path)).json()) as {
    slug: string;
    name: string;
    description: string;
    status: string;
    allowedRoleIds: number[];
    publishedVersion: { config: Record<string, unknown> };
  }[];
  const row = rows.find((d) => d.slug === slug)!;
  const { name, description, status, allowedRoleIds } = row;
  const { bindingSnapshots: _labels, modelName: _name, ...config } = row.publishedVersion.config;
  const response = await session.json(path + "/" + slug, "PUT", {
    name,
    description,
    status,
    allowedRoleIds,
    ...config,
    ...changes,
  });
  expect(response.status).toBe(200);
  return response;
}
export async function publishBindings(
  session: TestSession,
  key: "skillIds" | "mcpServerIds",
  slugs: string[],
  slug = "copilot",
) {
  const rows = (await (
    await session.request("/api/agents/" + (key === "skillIds" ? "skills" : "mcp-servers"))
  ).json()) as { slug: string; id: number }[];
  const ids = slugs.map((name) => rows.find((row) => row.slug === name)!.id);
  return publishSettings(session, { [key]: ids }, slug);
}
export async function privateDefinition(session: TestSession, slug: string, roleId: number) {
  const response = await session.json(path, "POST", {
    slug,
    name: "Private",
    description: "",
    status: "active",
    allowedRoleIds: [roleId],
    systemPrompt: "",
    tools: [],
    modelConfig: null,
    skillIds: [],
    knowledgeBaseIds: [],
    mcpServerIds: [],
    departmentAuditSkill: false,
    delegateAgentSlugs: [],
    maxDelegationDepth: 2,
    maxDelegationsPerRun: 5,
  });
  expect(response.status).toBe(201);
}
