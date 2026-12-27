import { createSkillSource } from "@tenson/agent/server";
import { fakeText } from "@tenson/agent/testing";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { strToU8, unzipSync, zipSync } from "fflate";
import { afterAll, beforeAll, expect, it } from "vitest";

import { publishBindings } from "../support/agent-definition";
import { agentTurn } from "../support/agent-turn";
import {
  TEST_BASE_URL,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

const adapter = fakeText();
const base = "/api/agents/skills";
const slug = "review-files";
const raw = `---
name: review-files
description: Review files
license: MIT
compatibility: Offline
---
Read references/guide.md`;
const script = 'throw new Error("ARCHIVED_ONLY")';
const archive = zipSync({
  "SKILL.md": strToU8(raw),
  "references/guide.md": strToU8("部门指引"),
  "assets/logo.bin": new Uint8Array([0, 255]),
  "scripts/check.js": strToU8(script),
  LICENSE: strToU8("MIT"),
});
let h: ApiTestHarness;
let owner: TestSession;

function upload(bytes: Uint8Array<ArrayBuffer>, overwrite = false) {
  const body = new FormData();
  body.set("file", new File([bytes], slug + ".zip"));
  if (overwrite) body.set("overwrite", "true");
  return owner.request(base + "/import-file", {
    method: "POST",
    body,
    headers: { Origin: TEST_BASE_URL },
  });
}

beforeAll(async () => {
  h = await createApiTestHarness({ seed: true, agent: { adapter, sampleRate: 0 } });
  owner = await h.signIn("admin", "Admin123!");
  expect((await upload(archive)).status).toBe(201);
  expect(
    (
      await owner.json(base + "/" + slug, "PATCH", {
        status: "active",
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
      })
    ).status,
  ).toBe(200);
  await publishBindings(owner, "skillIds", [slug]);
});
afterAll(async () => {
  await h?.dispose();
});

it("loads the original Skill document and exposes optional metadata in the authorized catalog", async () => {
  const source = createSkillSource(h.db, "copilot", [PERMISSIONS.SYSTEM_USER_LIST]);
  expect(await source.list()).toContainEqual({
    name: slug,
    description: "Review files",
    license: "MIT",
    compatibility: "Offline",
  });
  expect(await source.load(slug)).toBe(raw);
});

it("separates resources from archived scripts and rechecks access on every read", async () => {
  const source = createSkillSource(h.db, "copilot", [PERMISSIONS.SYSTEM_USER_LIST]);
  expect(await source.listResources!(slug)).toEqual(["assets/logo.bin", "references/guide.md"]);
  expect(await source.readResource!(slug, "references/guide.md")).toBe("部门指引");
  expect(await source.readResource!(slug, "assets/logo.bin")).toEqual(new Uint8Array([0, 255]));
  expect(await source.listScripts(slug)).toEqual([
    { path: "scripts/check.js", executable: false, reason: "no-runtime" },
  ]);
  expect(await source.readScript!(slug, "scripts/check.js")).toEqual(strToU8(script));
  await expect(source.readResource!(slug, "scripts/check.js")).rejects.toThrow("FORBIDDEN");
  await expect(source.readScript!(slug, "references/guide.md")).rejects.toThrow("FORBIDDEN");
  await expect(source.readResource!(slug, "../LICENSE")).rejects.toThrow(/unsafe/);
  await expect(source.readScript!(slug, "../check.js")).rejects.toThrow(/unsafe/);
  for (const denied of [
    createSkillSource(h.db, "other", [PERMISSIONS.SYSTEM_USER_LIST]),
    createSkillSource(h.db, "copilot", [PERMISSIONS.AGENT_CHAT]),
  ]) {
    expect(await denied.listResources!(slug)).toEqual([]);
    expect(await denied.listScripts(slug)).toEqual([]);
    await expect(denied.readResource!(slug, "references/guide.md")).rejects.toThrow("FORBIDDEN");
    await expect(denied.readScript!(slug, "scripts/check.js")).rejects.toThrow("FORBIDDEN");
  }
});

it("activates the Skill in chat before reading resources, without exposing executable tools or script bytes", async () => {
  const results: unknown[] = [];
  const tools = new Set<string>();
  let initialTools: string[] = [];
  adapter.setResponses([
    ({ request }) => {
      initialTools = request.tools?.map((tool) => tool.name) ?? [];
      return { toolCalls: [{ name: "load_skill", input: { name: slug } }] };
    },
    ({ request }) => {
      for (const tool of request.tools ?? []) tools.add(tool.name);
      return {
        toolCalls: [{ name: "read_resource", input: { skill: slug, path: "references/guide.md" } }],
      };
    },
    ({ request }) => {
      results.push(...request.messages.filter((m) => m.role === "tool").map((m) => m.content));
      return { text: "Reviewed" };
    },
  ]);
  const response = await owner.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn("review-thread", "review-run"),
  );
  const stream = await response.text();
  expect(stream).toContain("Reviewed");
  expect(initialTools).toContain("load_skill");
  expect(initialTools).not.toContain("read_resource");
  expect(tools).toContain("read_resource");
  expect(tools).not.toContain("run_script");
  expect(results[0]).toContain("no-runtime");
  expect(results[0]).toContain("references/guide.md");
  expect(results[1]).toContain("部门指引");
  expect(stream).toContain("read_resource");
  expect(await (await owner.request("/api/agent/runs/review-run")).json()).toMatchObject({
    toolCalls: [
      { kind: "skill", toolName: "load_skill", sequence: 1 },
      { kind: "skill", toolName: "read_resource", sequence: 2 },
    ],
  });
  expect(JSON.stringify(results)).not.toContain("ARCHIVED_ONLY");
});

const builtin = "dept-audit-export";
const url = (name: string, path: string) => `${base}/${name}/${path}`;

it("lists only file metadata in tree order for installed and built-in Skills", async () => {
  const response = await owner.request(url(slug, "files"));
  expect(response.status).toBe(200);
  const entry = (path: string, kind: string, sizeBytes: number, isText = true) => ({
    path,
    kind,
    sizeBytes,
    isText,
    sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(await response.json()).toEqual({
    files: [
      entry("SKILL.md", "skill", raw.length),
      entry("references/guide.md", "reference", 12),
      entry("scripts/check.js", "script", script.length),
      entry("assets/logo.bin", "asset", 2, false),
      entry("LICENSE", "other", 3),
    ],
  });
  expect(await (await owner.request(url(builtin, "files"))).json()).toEqual({
    files: [entry("SKILL.md", "skill", expect.any(Number))],
  });
});

it("previews original text, withholds binary bytes and rejects unsafe paths", async () => {
  const preview = (name: string, path: string) =>
    owner.request(url(name, "files/content?path=" + encodeURIComponent(path)));
  expect(await (await preview(slug, "SKILL.md")).json()).toEqual({
    path: "SKILL.md",
    kind: "skill",
    isText: true,
    sizeBytes: raw.length,
    content: raw,
  });
  expect(await (await preview(builtin, "SKILL.md")).json()).toMatchObject({
    content: expect.stringContaining("name: dept-audit-export"),
  });
  expect(await (await preview(slug, "assets/logo.bin")).json()).toEqual({
    path: "assets/logo.bin",
    kind: "asset",
    isText: false,
    sizeBytes: 2,
    content: null,
  });
  expect(await (await preview(slug, "scripts/check.js")).json()).toMatchObject({ content: script });
  for (const name of [slug, builtin]) {
    expect((await preview(name, "../SKILL.md")).status).toBe(400);
    expect((await preview(name, "missing.txt")).status).toBe(404);
  }
});

it("exports reproducible ZIPs and preserves all bytes and the bundle digest on re-import", async () => {
  async function exportSkill(name: string) {
    const download = () => owner.request(url(name, "export"));
    const response = await download();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${name}.zip"`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(await (await download()).bytes()).toEqual(bytes);
    return bytes;
  }
  const builtInFiles = unzipSync(await exportSkill(builtin));
  expect(Object.keys(builtInFiles)).toEqual(["SKILL.md"]);
  expect(new TextDecoder().decode(builtInFiles["SKILL.md"])).toContain("name: dept-audit-export");
  const bytes = await exportSkill(slug);
  const files = unzipSync(bytes);
  expect(files).toEqual(unzipSync(archive));
  const before = (await (await owner.request(base)).json()) as {
    slug: string;
    bundleSha256: string;
  }[];
  const imported = await upload(bytes, true);
  expect(imported.status).toBe(200);
  expect(await imported.json()).toMatchObject({
    slug,
    bundleSha256: before.find((item) => item.slug === slug)!.bundleSha256,
  });
});

it("requires list and per-Skill Permissions and blocks Impersonation on all three endpoints", async () => {
  const user = await h.createUser({
    name: "File Reader",
    username: "file_reader",
    email: "file_reader@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const reader = await h.signIn("file_reader", "Password123!");
  const paths = [slug, builtin].flatMap((name) =>
    ["files", "files/content?path=SKILL.md", "export"].map((endpoint) => url(name, endpoint)),
  );
  for (const path of paths) expect((await reader.request(path)).status).toBe(403);
  const role = await owner.json("/api/roles", "POST", {
    name: "File Reader",
    code: "file_reader",
    dataScope: DATA_SCOPES.DEPT,
    permissionCodes: [PERMISSIONS.AGENT_SKILL_LIST],
  });
  const { id } = (await role.json()) as { id: number };
  expect((await owner.json("/api/users/" + user.id, "PATCH", { roleIds: [id] })).status).toBe(200);
  const limited = await h.signIn("file_reader", "Password123!");
  expect((await limited.request(base)).status).toBe(200);
  for (const path of paths) expect((await limited.request(path)).status).toBe(404);
  const impersonate = await owner.json(`/api/users/${user.id}/impersonate`, "POST");
  expect(impersonate.status).toBe(200);
  const headers = {
    Cookie: impersonate.headers.get("set-cookie")!.split(";")[0]!,
    Origin: TEST_BASE_URL,
  };
  for (const path of paths) expect((await h.app.request(path, { headers })).status).toBe(403);
});

it("revokes runtime reads on disable while retaining management access to the files", async () => {
  const source = createSkillSource(h.db, "copilot", [PERMISSIONS.SYSTEM_USER_LIST]);
  const status = (value: string) => owner.json(base + "/" + slug, "PATCH", { status: value });
  expect(await source.listResources!(slug)).toContain("references/guide.md");
  expect((await status("disabled")).status).toBe(200);
  try {
    await expect(source.load(slug)).rejects.toThrow("FORBIDDEN");
    expect(await source.listResources!(slug)).toEqual([]);
    expect(await source.listScripts(slug)).toEqual([]);
    await expect(source.readResource!(slug, "references/guide.md")).rejects.toThrow("FORBIDDEN");
    await expect(source.readScript!(slug, "scripts/check.js")).rejects.toThrow("FORBIDDEN");
    expect((await owner.request(url(slug, "files"))).status).toBe(200);
  } finally {
    expect((await status("active")).status).toBe(200);
  }
});
