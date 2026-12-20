import { randomUUID } from "node:crypto";
import { text } from "node:stream/consumers";

import type { SandboxRunRequest } from "@tenson/agent/code-mode";
import { fakeText } from "@tenson/agent/testing";
import { DATA_SCOPES, PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { createS3ObjectStorageClient } from "../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../support/agent-attachments";
import { agentTurn } from "../support/agent-turn";
import { attachmentTest } from "../support/attachments";
import {
  createApiTestHarness,
  TEST_BASE_URL,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

const adapter = fakeText();
const requests: SandboxRunRequest[] = [];
const slug = "weekly-report";
const skills = "/api/agents/skills";
const sandbox = "/api/agents/settings/sandbox";
const definitions = "/api/agents/definitions";
const chat = "/api/agents/copilot/chat";
const settings = {
  mode: "remote",
  endpoint: "http://127.0.0.1:7999",
  cpuLimit: 1,
  memoryMb: 128,
  diskMb: 8,
  timeoutMs: 1000,
  maxOutputBytes: 1024,
};
const bundle = {
  "SKILL.md": strToU8("---\nname: weekly-report\ndescription: Weekly report\n---\nRead the guide."),
  "scripts/run.py": strToU8('print("private-source")'),
  "scripts/a.js": strToU8("console.log(1)"),
  "scripts/b.mjs": strToU8("console.log(2)"),
  "scripts/c.cjs": strToU8("console.log(3)"),
  "scripts/other.sh": strToU8("echo hello"),
  "references/guide.md": strToU8("guide"),
  "assets/logo.bin": new Uint8Array([0, 255]),
  LICENSE: strToU8("MIT"),
  ["assets/" + ("a".repeat(100) + "/").repeat(6) + "logo.png"]: new Uint8Array([1, 2]),
};
const governance = {
  status: "active",
  agentIds: ["copilot"],
  requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
};
const load = { toolCalls: [{ name: "load_skill", input: { name: slug } }] };
let available = true;
let h: ApiTestHarness;
let admin: TestSession;

async function install(session: TestSession, assets: Record<string, Uint8Array> = {}) {
  const body = new FormData();
  body.set("file", new File([zipSync({ ...bundle, ...assets })], slug + ".zip"));
  expect(
    (
      await session.request(skills + "/import-file", {
        method: "POST",
        body,
        headers: { Origin: TEST_BASE_URL },
      })
    ).status,
  ).toBe(201);
  expect((await session.json(skills + "/" + slug, "PATCH", governance)).status).toBe(200);
}
async function codeMode(session: TestSession, enabled: boolean) {
  const [definition] = (await (await session.request(definitions)).json()) as Record<
    string,
    unknown
  >[];
  const { slug, isBuiltin, ...fields } = definition!;
  expect(isBuiltin).toBe(true);
  expect(
    (await session.json(definitions + "/" + slug, "PUT", { ...fields, codeModeEnabled: enabled }))
      .status,
  ).toBe(200);
}
beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: {
      adapter,
      sampleRate: 0,
      sandboxAllowedHosts: ["127.0.0.1:7999"],
      sandboxRunner: {
        probe: async () => ({ ok: available, latencyMs: 1 }),
        async run(request) {
          requests.push(request);
          return {
            ok: true,
            exitCode: 0,
            timedOut: false,
            stdout: "report",
            stderr: "",
            outputFiles: [],
            metrics: {
              durationMs: 14,
              peakMemoryMb: 13,
              cpuTimeMs: 5,
              outputBytes: 6,
              truncatedStdout: false,
              truncatedStderr: false,
            },
          };
        },
      },
    },
  });
  admin = await h.signIn("admin", "Admin123!");
  await install(admin);
  await codeMode(admin, true);
  expect((await admin.json(sandbox, "PUT", settings)).status).toBe(200);
});
afterAll(async () => h?.dispose());

async function inventory(session: TestSession) {
  let tools: string[] = [];
  let result = "";
  adapter.setResponses([
    load,
    ({ request }) => {
      tools = request.tools?.map((t) => t.name) ?? [];
      const content = request.messages.find((m) => m.role === "tool")?.content;
      if (typeof content === "string") result = content;
      return { text: "done" };
    },
  ]);
  const stream = await (
    await session.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))
  ).text();
  expect(stream).toContain("done");
  expect(stream).not.toContain("private-source");
  return { tools, scripts: (JSON.parse(result) as { scripts: unknown[] }).scripts };
}

it("advertises only supported scripts to the model after enabling the sandbox for an installed Skill", async () => {
  const { scripts } = await inventory(admin);
  expect(scripts).toEqual([
    { path: "scripts/a.js", executable: true },
    { path: "scripts/b.mjs", executable: true },
    { path: "scripts/c.cjs", executable: true },
    { path: "scripts/other.sh", executable: false, reason: "unsupported-language" },
    { path: "scripts/run.py", executable: true },
  ]);
});

const runScript = (scriptPath = "scripts/run.py", skillSlug = slug) => ({
  toolCalls: [{ name: "runSkillScript", input: { skillSlug, scriptPath } }],
});

it("blocks runSkillScript until the target Skill has been activated in the current turn", async () => {
  const before = requests.length;
  let result = "";
  adapter.setResponses([
    runScript(),
    ({ request }) => {
      const content = request.messages.find((m) => m.role === "tool")?.content;
      if (typeof content === "string") result = content;
      return { text: "blocked-before-load" };
    },
  ]);
  const stream = await (
    await admin.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))
  ).text();
  expect(stream).toContain("blocked-before-load");
  expect(requests).toHaveLength(before);
  expect(result).toContain("FORBIDDEN");
});

it("dispatches the exact entry from the entire previously archived bundle as read-only input", async () => {
  adapter.setResponses([load, runScript(), { text: "finished" }]);
  const stream = await (
    await admin.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))
  ).text();
  expect(stream).toContain("finished");
  const request = requests.at(-1);
  expect(request).toMatchObject({
    language: "python",
    entryPath: "skill/scripts/run.py",
    limits: {
      networkEnabled: false,
      cpuLimit: 1,
      memoryMb: 128,
      diskMb: 8,
      timeoutMs: 1000,
      maxOutputBytes: 1024,
    },
    signal: expect.any(AbortSignal),
  });
  expect(request).not.toHaveProperty("code");
  expect(request!.inputFiles).toHaveLength(Object.keys(bundle).length);
  for (const [path, content] of Object.entries(bundle)) {
    expect(request!.inputFiles).toContainEqual({
      path: "skill/" + path,
      content: Buffer.from(content),
      readOnly: true,
    });
  }
  expect(stream).not.toContain("private-source");
});

it("rejects undeclared entries, non-scripts, unsupported languages and unsafe paths before dispatch", async () => {
  const before = requests.length;
  const paths = [
    "scripts/../scripts/run.py",
    "/scripts/run.py",
    "scripts/\\run.py",
    "scripts/run.py\0.py",
    "scripts/missing.py",
    "SKILL.md",
    "references/guide.md",
    "assets/logo.bin",
    "scripts/other.sh",
  ];
  const calls = [
    ...paths.map((path) => runScript(path)),
    runScript("scripts/run.py", "not-installed"),
  ];
  let results: unknown[] = [];
  adapter.setResponses([
    load,
    { toolCalls: calls.flatMap((call) => call.toolCalls) },
    ({ request }) => {
      results = request.messages
        .filter((m) => m.role === "tool")
        .slice(1)
        .map((m) => m.content);
      return { text: "blocked" };
    },
  ]);
  await (await admin.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))).text();
  expect(requests).toHaveLength(before);
  expect(results).toHaveLength(calls.length);
  for (const result of results) expect(result).toContain("FORBIDDEN");
});

attachmentTest(
  "binds only scanned Skill outputs and traces the same script in chat, Agent Run and Audit Log",
  async ({ rustfs, onTestFinished }) => {
    const model = fakeText();
    const scanned: string[] = [];
    const mounted: SandboxRunRequest[] = [];
    const file = (path: string, body: string) => ({
      path,
      mimeType: "text/plain",
      content: Buffer.from(body),
      sizeBytes: Buffer.byteLength(body),
    });
    const host = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      fileScanner: {
        async scan(stream) {
          const body = await text(stream);
          scanned.push(body);
          return body === "infected" ? "infected" : "clean";
        },
      },
      agent: {
        adapter: model,
        sampleRate: 0,
        sandboxAllowedHosts: ["127.0.0.1:7999"],
        sandboxRunner: {
          async run(request) {
            mounted.push(request);
            return {
              ok: true,
              timedOut: false,
              exitCode: 0,
              stdout: "raw-output",
              stderr: "",
              metrics: {
                durationMs: 14,
                peakMemoryMb: 13,
                cpuTimeMs: 5,
                outputBytes: 10,
                truncatedStdout: false,
                truncatedStderr: false,
              },
              outputFiles: [
                file("report.txt", "released"),
                file("bad.txt", "infected"),
                file("unsafe.exe", "rejected"),
              ],
            };
          },
        },
      },
    });
    onTestFinished(host.dispose);
    await host.startWorkers(
      parseWorkerEnv({ DATABASE_URL: host.databaseUrl, REDIS_URL: host.redisUri }),
    );
    const session = await host.signIn("admin", "Admin123!");
    // Each input fits in 1 MiB separately. Together the bundle and attachment exceed it.
    await install(session, { "assets/data.bin": new Uint8Array(1024 * 1024 - 1024) });
    await codeMode(session, true);
    expect((await session.json(sandbox, "PUT", { ...settings, diskMb: 1 })).status).toBe(200);
    const thread = randomUUID();
    const runId = randomUUID();
    const source = "x".repeat(1024);
    const draft = await uploadAgentDraft(session, thread, source, "data.txt");
    await draft.confirm();
    await expect
      .poll(async () => (await draft.status()).json(), { timeout: 10000 })
      .toMatchObject({ canSend: true });
    const scriptPath = "scripts/b.mjs";
    model.setResponses([load, runScript(scriptPath), { text: "finished" }]);
    const overBudget = await (
      await session.json(chat, "POST", {
        ...agentTurn(thread, randomUUID()),
        messages: [{ id: randomUUID(), role: "user", content: "run report" }],
        forwardedProps: { attachmentIds: [draft.fileId] },
      })
    ).text();
    expect(overBudget).toContain("runSkillScript");
    expect(mounted).toHaveLength(0);
    expect((await session.json(sandbox, "PUT", settings)).status).toBe(200);
    model.setResponses([load, runScript(scriptPath), { text: "finished" }]);
    const stream = await (await session.json(chat, "POST", agentTurn(thread, runId))).text();
    expect(mounted[0]).toMatchObject({ entryPath: "skill/scripts/b.mjs", language: "javascript" });
    expect(mounted[0]?.inputFiles).toContainEqual({
      path: "inputs/" + draft.fileId + "/data.txt",
      mimeType: "text/plain",
      content: Buffer.from(source),
      readOnly: true,
    });
    expect(scanned).toContain("infected");
    expect(scanned).not.toContain("rejected");
    expect(stream).toContain("report.txt");
    expect(stream).not.toMatch(/bad.txt|unsafe.exe|private-source|downloadUrl/);
    const history = (await (await session.request(chat + "?threadId=" + thread)).json()) as {
      messages: {
        parts: { resultMetadata?: { messageId: string; files: { fileId: number }[] } }[];
      }[];
    };
    const card = history.messages
      .flatMap((m) => m.parts)
      .find((p) => p.resultMetadata?.files)?.resultMetadata;
    expect(card?.files).toMatchObject([{ filename: "report.txt", status: "ready" }]);
    const id = card!.files[0]!.fileId;
    const download = await session.request(
      agentAttachmentPath(thread) + "/" + id + "/download-url?messageId=" + card!.messageId,
    );
    const { downloadUrl } = (await download.json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("released");
    const summary = {
      skillSlug: slug,
      scriptPath,
      language: "javascript",
      ok: true,
      exitCode: 0,
      timedOut: false,
      durationMs: 14,
      peakMemoryMb: 13,
      cpuTimeMs: 5,
      outputBytes: 10,
      truncated: false,
      outputFileCount: 1,
      outputFileIds: [id],
    };
    expect(card).toMatchObject(summary);
    const detail = await (await session.request("/api/agents/runs/" + runId)).json();
    expect(detail).toMatchObject({ sandboxExecutions: [summary] });
    await expect
      .poll(async () => {
        const { items } = (await (
          await session.request("/api/logs/audit?action=agent:code:execute")
        ).json()) as { items: { id: number }[] };
        if (!items[0]) return;
        const audit = await (await session.request("/api/logs/audit/" + items[0].id)).json();
        expect(JSON.stringify([audit, detail])).not.toMatch(
          /raw-output|private-source|console.log|infected|unsafe.exe/,
        );
        return audit;
      })
      .toMatchObject({ payload: { meta: { ...summary, runId, threadId: thread } } });
  },
  60000,
);

async function operator(username: string, permissionCodes: PermissionCode[]) {
  const role = await admin.json("/api/roles", "POST", {
    name: username,
    code: username,
    dataScope: DATA_SCOPES.SELF,
    permissionCodes,
  });
  expect(role.status).toBe(201);
  const { id: roleId } = (await role.json()) as { id: number };
  const user = await h.createUser({
    username,
    name: username,
    email: username + "@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect((await admin.json("/api/users/" + user.id, "PATCH", { roleIds: [roleId] })).status).toBe(
    200,
  );
  return { session: await h.signIn(username, "Password123!"), id: user.id };
}

it("keeps scripts archived without a reachable sandbox, code mode or execution Permission and blocks Impersonation", async () => {
  async function archived(session: TestSession) {
    const { tools, scripts } = await inventory(session);
    expect(tools).not.toContain("runSkillScript");
    expect(scripts).toContainEqual({
      path: "scripts/run.py",
      executable: false,
      reason: "no-runtime",
    });
  }
  const reader = await operator("script_reader", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.SYSTEM_USER_LIST,
  ]);
  await archived(reader.session);
  const acting = await h.signIn("admin", "Admin123!");
  const response = await acting.json("/api/users/" + reader.id + "/impersonate", "POST");
  expect(response.status).toBe(200);
  acting.applyResponse(response);
  expect((await acting.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))).status).toBe(403);
  try {
    available = false;
    await archived(admin);
    available = true;
    await codeMode(admin, false);
    await archived(admin);
    await codeMode(admin, true);
    expect((await admin.json(sandbox, "PUT", { ...settings, mode: "disabled" })).status).toBe(200);
    await archived(admin);
  } finally {
    available = true;
    await codeMode(admin, true);
    await admin.json(sandbox, "PUT", settings);
  }
});

it("requires every Skill Permission at tool registration and rechecks governance and platform grants at dispatch", async () => {
  const before = requests.length;
  const caller = await operator("script_caller", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.AGENT_CODE_EXECUTE,
    PERMISSIONS.SYSTEM_USER_LIST,
  ]);
  const skill = skills + "/" + slug;
  const restricted = {
    ...governance,
    requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_EXPORT],
  };
  async function turn(change?: () => Promise<Response>) {
    let names: string[] = [];
    let updated = false;
    adapter.setResponses([
      ({ request }) => {
        names = request.tools?.map((tool) => tool.name) ?? [];
        return change ? load : runScript();
      },
      ...(change
        ? [
            async () => {
              updated = (await change()).ok;
              return runScript();
            },
          ]
        : []),
      { text: "done" },
    ]);
    const stream = await (
      await caller.session.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))
    ).text();
    expect(names).toContain("runCode");
    if (change) {
      expect(names).toContain("runSkillScript");
      expect(updated).toBe(true);
      expect(stream).toContain("FORBIDDEN");
    } else expect(names).not.toContain("runSkillScript");
    expect(requests).toHaveLength(before);
  }
  try {
    await turn(() => admin.json(skill, "PATCH", restricted));
    await turn();
    for (const change of [
      { ...governance, status: "disabled" },
      { ...governance, agentIds: [] },
    ]) {
      await admin.json(skill, "PATCH", governance);
      await turn(() => admin.json(skill, "PATCH", change));
    }
    await admin.json(skill, "PATCH", governance);
    await turn(() => admin.json(sandbox, "PUT", { ...settings, mode: "disabled" }));
    await admin.json(sandbox, "PUT", settings);
    await turn(() => admin.json("/api/users/" + caller.id, "PATCH", { roleIds: [] }));
  } finally {
    await admin.json(skill, "PATCH", governance);
    await admin.json(sandbox, "PUT", settings);
  }
});

it("exposes only the platform switch to Skill readers without settings access", async () => {
  const { session } = await operator("skill_viewer", [PERMISSIONS.AGENT_SKILL_LIST]);
  expect((await session.request(sandbox)).status).toBe(403);
  const status = async () => (await session.request(skills + "/runtime")).json();
  expect(await status()).toEqual({ sandboxEnabled: true });
  try {
    await admin.json(sandbox, "PUT", { ...settings, mode: "disabled" });
    expect(await status()).toEqual({ sandboxEnabled: false });
  } finally {
    await admin.json(sandbox, "PUT", settings);
  }
});
