import { fakeText } from "@tenson/agent/testing";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, expect, it } from "vitest";

import { departmentAudit } from "../../src/modules/agent/skills/builtins";
import { publishBindings } from "../support/agent-definition";
import { agentTurn } from "../support/agent-turn";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  type TestSession,
} from "../support/harness";

const chatPath = "/api/agents/copilot/chat";
const skillsPath = "/api/agents/skills";
const adapter = fakeText();

let h: ApiTestHarness;
let admin: TestSession;
let limitedUser: TestSession;
let limitedUserId: string;
let analyst: TestSession;

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: {
      adapter,
      sampleRate: 0,
    },
  });
  admin = await h.signIn("admin", "Admin123!");

  // User with ONLY agent:chat
  const chatOnlyRoleRes = await admin.json("/api/roles", "POST", {
    name: "Explicit Skill Chat Only",
    code: "explicit_skill_chat_only",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  expect(chatOnlyRoleRes.status).toBe(201);
  const { id: chatOnlyRoleId } = (await chatOnlyRoleRes.json()) as { id: number };
  const limited = await h.createUser({
    name: "Limited",
    username: "limited-skill",
    email: "limited-skill@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  limitedUserId = limited.id;
  expect(
    (await admin.json(`/api/users/${limited.id}`, "PATCH", { roleIds: [chatOnlyRoleId] })).status,
  ).toBe(200);
  limitedUser = await h.signIn("limited-skill", "Password123!");

  // User with agent:chat + system:user:list + system:user:export (can use dept-audit-export & role SOP)
  const analystRoleRes = await admin.json("/api/roles", "POST", {
    name: "Explicit Skill Analyst",
    code: "explicit_skill_analyst",
    dataScope: DATA_SCOPES.DEPT_AND_CHILD,
    permissionCodes: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_USER_EXPORT,
    ],
  });
  expect(analystRoleRes.status).toBe(201);
  const { id: analystRoleId } = (await analystRoleRes.json()) as { id: number };
  const analystUser = await h.createUser({
    name: "Analyst",
    username: "analyst-skill",
    email: "analyst-skill@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect(
    (await admin.json(`/api/users/${analystUser.id}`, "PATCH", { roleIds: [analystRoleId] }))
      .status,
  ).toBe(200);
  analyst = await h.signIn("analyst-skill", "Password123!");

  // Seed active public skill, active privileged skill, and disabled skill.
  expect(
    (
      await admin.json(skillsPath, "POST", {
        slug: "public-checklist",
        name: "Public Checklist",
        description: "General review checklist",
        contentMd: "ALWAYS_INCLUDE_PUBLIC_CHECKLIST_TOKEN",
        requiredPermissions: [PERMISSIONS.AGENT_CHAT],
        status: "active",
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await admin.json(skillsPath, "POST", {
        slug: "privileged-ops",
        name: "Privileged Ops",
        description: "Admin-only operation guide",
        contentMd: "SECRET_ADMIN_SOP_TOKEN",
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_DELETE],
        status: "active",
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await admin.json(skillsPath, "POST", {
        slug: "disabled-guide",
        name: "Disabled Guide",
        description: "Turned off guide",
        contentMd: "DISABLED_SOP_TOKEN",
        requiredPermissions: [PERMISSIONS.AGENT_CHAT],
        status: "disabled",
      })
    ).status,
  ).toBe(201);
  await publishBindings(admin, "skillIds", ["public-checklist", "privileged-ops"]);
});

afterAll(async () => h?.dispose());

it("injects an authorized DB skill for the current turn only without persisting it", async () => {
  let firstPrompts = "";
  let secondPrompts = "";
  adapter.setResponses([
    ({ request }) => {
      firstPrompts = JSON.stringify(request.systemPrompts);
      return { text: "Followed public checklist." };
    },
    ({ request }) => {
      secondPrompts = JSON.stringify(request.systemPrompts);
      return { text: "Plain follow-up." };
    },
  ]);

  const res1 = await limitedUser.json(chatPath, "POST", {
    ...agentTurn("skill-turn-1", "skill-run-1"),
    forwardedProps: { skillName: "public-checklist" },
  });
  expect(res1.status).toBe(200);
  expect(await res1.text()).toContain("RUN_FINISHED");
  expect(firstPrompts).toContain("public-checklist");
  expect(firstPrompts).toContain("ALWAYS_INCLUDE_PUBLIC_CHECKLIST_TOKEN");

  // Transcript must not leak the injected system skill supplement.
  const historyRes = await limitedUser.request(`${chatPath}?threadId=skill-turn-1`);
  expect(historyRes.status).toBe(200);
  const historyText = await historyRes.text();
  expect(historyText).not.toContain("ALWAYS_INCLUDE_PUBLIC_CHECKLIST_TOKEN");
  expect(historyText).not.toContain("explicit_skill");

  // Subsequent turn without skillName must not retain the prior turn's skill supplement.
  const res2 = await limitedUser.json(chatPath, "POST", agentTurn("skill-turn-1", "skill-run-2"));
  expect(res2.status).toBe(200);
  expect(await res2.text()).toContain("RUN_FINISHED");
  expect(secondPrompts).not.toContain("ALWAYS_INCLUDE_PUBLIC_CHECKLIST_TOKEN");
});

it("loads the built-in dept-audit-export skill when authorized and rejects when unauthorized", async () => {
  let analystPrompts = "";
  adapter.setResponses([
    ({ request }) => {
      analystPrompts = JSON.stringify(request.systemPrompts);
      return { text: "Loaded department audit skill." };
    },
  ]);

  const okRes = await analyst.json(chatPath, "POST", {
    ...agentTurn("builtin-skill-ok", "builtin-run-1"),
    forwardedProps: { skillName: departmentAudit.slug },
  });
  expect(okRes.status).toBe(200);
  expect(await okRes.text()).toContain("RUN_FINISHED");
  expect(analystPrompts).toContain(departmentAudit.slug);
  expect(analystPrompts).toContain("<explicit_skill");
  expect(analystPrompts).toContain("countBannedUsers");

  const callsBefore = adapter.state.callCount;
  const deniedRes = await limitedUser.json(chatPath, "POST", {
    ...agentTurn("builtin-skill-denied", "builtin-run-2"),
    forwardedProps: { skillName: departmentAudit.slug },
  });
  expect(deniedRes.status).toBe(403);
  expect(await deniedRes.json()).toMatchObject({ reasonCode: "SKILL_UNAVAILABLE" });
  expect(adapter.state.callCount).toBe(callsBefore);
});

it("rejects missing, disabled, and unauthorized skills with 403 before invoking the model or creating a thread", async () => {
  const callsBefore = adapter.state.callCount;
  for (const [index, slug] of ["nonexistent-skill", "disabled-guide", "privileged-ops"].entries()) {
    const res = await limitedUser.json(chatPath, "POST", {
      ...agentTurn(`rejected-skill-${index}`, `rejected-run-${index}`),
      forwardedProps: { skillName: slug },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reasonCode: "SKILL_UNAVAILABLE" });
  }
  expect(adapter.state.callCount).toBe(callsBefore);

  const threadsRes = await limitedUser.request("/api/agents/copilot/threads");
  const threads = (await threadsRes.json()) as { id: string }[];
  expect(threads.some((t) => t.id.startsWith("rejected-skill-"))).toBe(false);
});

it("rejects malformed skillName values with 400 before invoking the model", async () => {
  const callsBefore = adapter.state.callCount;
  for (const [index, skillName] of ["../public-checklist", "INVALID", "a".repeat(65)].entries()) {
    const res = await admin.json(chatPath, "POST", {
      ...agentTurn(`bad-skill-${index}`, `bad-skill-run-${index}`),
      forwardedProps: { skillName },
    });
    expect(res.status).toBe(400);
  }
  expect(adapter.state.callCount).toBe(callsBefore);
});

it("blocks Impersonation sessions from invoking chat with an explicit skill", async () => {
  const callsBefore = adapter.state.callCount;
  const startRes = await admin.json(`/api/users/${limitedUserId}/impersonate`, "POST");
  expect(startRes.status).toBe(200);
  const impersonated = createTestSession(h.app, startRes.headers.getSetCookie());
  const res = await impersonated.json(chatPath, "POST", {
    ...agentTurn("imp-skill-thread", "imp-skill-run"),
    forwardedProps: { skillName: "public-checklist" },
  });
  expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
  expect(adapter.state.callCount).toBe(callsBefore);
  expect((await impersonated.json("/api/sessions/stop-impersonating", "POST")).status).toBe(200);
});
