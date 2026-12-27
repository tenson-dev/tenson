import { once } from "node:events";
import { createServer } from "node:http";

import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, expect, it } from "vitest";

import { publishBindings } from "../support/agent-definition";
import {
  TEST_BASE_URL,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

const skills = "/api/agents/skills";
const install = skills + "/import-source";
const bundlePaths = new Map([
  ["ch", "/bundle/ch.zip"],
  ["cn", "/bundle/cn.zip"],
]);
let h: ApiTestHarness;
let owner: TestSession;
let origin: string;
let release = "1";
function document(slug: string, version = "1") {
  return strToU8(
    "---\nname: " + slug + "\ndescription: Release " + version + "\n---\n\nPRIVATE_INSTRUCTIONS",
  );
}

const server = createServer((req, res) => {
  if (req.headers.cookie || req.headers.authorization) {
    res.writeHead(403).end();
    return;
  }
  const url = new URL(req.url!, origin);
  function sendJson(body: unknown) {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
  }
  switch (url.pathname) {
    case "/codeload.github.com/org/repo/zip/refs/tags/v2":
      res.end(
        zipSync({
          "repo-v2/skills/item/SKILL.md": document("linked"),
          "repo-v2/other/SKILL.md": document("other"),
        }),
      );
      break;
    case "/codeload.github.com/org/repo/zip/main":
    case "/gitlab.com/team/repo/-/archive/main/repo-main.zip":
    case "/codeload.github.com/org/repo/zip/abc123": {
      const slug = url.pathname.includes("abc123")
        ? "federated"
        : url.pathname.includes("gitlab")
          ? "lab"
          : "hub";
      res.end(
        zipSync({
          "repo-root/skills/one/SKILL.md": document(slug),
          "repo-root/skills/two/SKILL.md": document("sibling"),
          "repo-root/skills/one/assets/icon": strToU8("abc"),
        }),
      );
      break;
    }
    case "/clawhub.ai/api/v1/skills/federated/install":
      if (url.searchParams.get("reference") !== "skills-sh:org/repo/federated") {
        res.writeHead(400).end();
        break;
      }
      sendJson({
        installKind: "github",
        github: { repo: "org/repo", commit: "abc123", path: "skills/one" },
      });
      break;
    case "/api.skillhub.cn/api/v1/download":
    case "/clawhub.ai/api/v1/download": {
      const slug = url.searchParams.get("slug");
      if (slug === "linked") {
        sendJson({
          archiveUrl: "https://github.com/org/repo/archive/refs/tags/v2.zip",
          path: "/skills/item/",
        });
        break;
      }
      const path = slug && bundlePaths.get(slug);
      if (!path) {
        res.writeHead(400).end();
        break;
      }
      sendJson({ archive: { downloadUrl: origin + path } });
      break;
    }
    case "/bundle/ch.zip":
    case "/bundle/cn.zip":
      res.end(zipSync({ "SKILL.md": document(url.pathname.slice(8, -4)) }));
      break;
    case "/redirect.zip":
      res.writeHead(302, { location: origin + "/direct.zip" }).end();
      break;
    case "/unsafe.zip":
      sendJson({ downloadUrl: "http://127.0.0.1/private.zip" });
      break;
    case "/secret.zip":
      sendJson({ archiveUrl: "http://admin:password@127.0.0.1/private.zip" });
      break;
    case "/large.zip":
      res.write(Buffer.alloc(10 * 1024 * 1024));
      res.end("x");
      break;
    case "/hops.zip": {
      const remaining = Number(url.searchParams.get("left"));
      if (remaining) sendJson({ archiveUrl: "/hops.zip?left=" + (remaining - 1) });
      else res.end(document("hops"));
      break;
    }
    case "/rolling.zip": {
      const files: Record<string, Uint8Array> = {
        "SKILL.md": document(release === "renamed" ? "other" : "rolling", release),
      };
      if (release === "2") files["references/notes.md"] = strToU8("notes");
      res.end(zipSync(files));
      break;
    }
    case "/demo.md":
      res.end(document("demo"));
      break;
    case "/direct.zip":
      res.end(zipSync({ "SKILL.md": document("direct") }));
      break;
    default:
      res.writeHead(404).end();
  }
});
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing source port");
  origin = "http://127.0.0.1:" + addr.port;
  h = await createApiTestHarness({
    seed: true,
    agent: { skillAllowedHosts: [new URL(origin).host] },
  });
  owner = await h.signIn("admin", "Admin123!");
});
afterAll(async () => {
  server.close();
  await h?.dispose();
});

it("installs anonymous Markdown and ZIP sources disabled and unbound", async () => {
  for (const [file, slug] of [
    ["demo.md", "demo"],
    ["direct.zip", "direct"],
  ]) {
    const source = origin + "/" + file;
    const response = await owner.json(install, "POST", { source: " " + source + "#readme " });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      slug,
      status: "disabled",
      boundAgents: [],
      requiredPermissions: [],
      sourceKind: "url",
      sourceRef: source,
      fileCount: 1,
    });
  }
});

it("imports Git folders and follows marketplace handoffs to a pinned commit or archive", async () => {
  const registry = await createApiTestHarness({
    seed: true,
    agent: {
      skillAllowedHosts: [
        new URL(origin).host,
        "codeload.github.com",
        "gitlab.com",
        "api.skillhub.cn",
        "clawhub.ai",
      ],
      skillSourceFetch: (input, init) => {
        const target = new URL(input instanceof Request ? input.url : input);
        return fetch(
          target.origin === origin
            ? target
            : origin + "/" + target.host + target.pathname + target.search,
          init,
        );
      },
    },
  });
  try {
    const operator = await registry.signIn("admin", "Admin123!");
    for (const [source, sourceKind, slug, fileCount] of [
      ["https://github.com/org/repo/tree/main/skills/one", "github", "hub", 2],
      ["https://gitlab.com/team/repo/-/blob/main/skills/one/SKILL.md", "gitlab", "lab", 2],
      ["linked", "clawhub", "linked", 1],
      ["@org/ch", "clawhub", "ch", 1],
      ["https://skillhub.cn/skills/cn", "skillhub", "cn", 1],
      ["skills-sh:org/repo/federated", "skills-sh", "federated", 2],
    ] as const) {
      const response = await operator.json(install, "POST", { source });
      const body = await response.json();
      expect(response.status, source + JSON.stringify(body)).toBe(201);
      expect(body).toMatchObject({ slug, sourceKind, fileCount });
    }
    const missing = await operator.json(
      install,
      "POST",
      { source: "skills-sh:org/repo/unknown" },
      { "Accept-Language": "en-US" },
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      messageKey: "errors.skillListingUnavailable",
      message: expect.stringContaining("GitHub"),
    });
  } finally {
    await registry.dispose();
  }
});

it("blocks private addresses, redirects, credentials, oversized bodies and a fourth handoff", async () => {
  for (const [source, key] of [
    ["http://127.0.0.1/private.md", "errors.skillBlocked"],
    [origin + "/unsafe.zip", "errors.skillBlocked"],
    [origin + "/secret.zip", "validation.skillSource"],
    [origin + "/redirect.zip", "errors.skillBlocked"],
    [origin + "/large.zip", "errors.skillBundleLimit"],
    [origin + "/hops.zip?left=4", "errors.skillFetch"],
  ]) {
    const response = await owner.json(install, "POST", { source }, { "Accept-Language": "en-US" });
    expect(response.status).toBe(400);
    const error = await response.json();
    expect(error).toMatchObject({ messageKey: key });
  }
  expect((await owner.json(install, "POST", { source: origin + "/hops.zip?left=3" })).status).toBe(
    201,
  );
});

it("keeps governance on overwrite and sync, redacts audit records and rejects a changed slug", async () => {
  const source = origin + "/rolling.zip?ref=PRIVATE_SOURCE";
  const governance = {
    status: "active",
    requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
  };
  const path = skills + "/rolling";
  const created = await owner.json(install, "POST", { source });
  expect(created.status).toBe(201);
  const initial = (await created.json()) as { id: number; bundleSha256: string };
  expect((await owner.json(path, "PATCH", governance)).status).toBe(200);
  expect((await owner.json(install, "POST", { source })).status).toBe(409);
  await publishBindings(owner, "skillIds", ["rolling"]);
  release = "2";
  const overwritten = await owner.json(install, "POST", { source, overwrite: true });
  expect(overwritten.status).toBe(200);
  expect(await overwritten.json()).toMatchObject({
    ...governance,
    id: initial.id,
    description: "Release 2",
    fileCount: 2,
  });
  release = "3";
  const synced = await owner.json(path + "/sync", "POST");
  expect(synced.status).toBe(200);
  const expected = {
    ...governance,
    id: initial.id,
    description: "Release 3",
    fileCount: 1,
    sourceRef: source,
    bundleSha256: expect.not.stringMatching(initial.bundleSha256),
  };
  expect(await synced.json()).toMatchObject(expected);
  release = "renamed";
  expect((await owner.json(path + "/sync", "POST")).status).toBe(400);
  expect(await (await owner.request(skills)).json()).toContainEqual(
    expect.objectContaining(expected),
  );
  for (const [action, route] of [
    ["create", install],
    ["update", path + "/sync"],
  ]) {
    const { items } = (await (
      await owner.request("/api/logs/audit?action=agent:skill:" + action)
    ).json()) as { items: { id: number; path: string; status: number }[] };
    const entries = items.filter((item) => item.path === route);
    const records = await Promise.all(
      entries.map(async (log) => (await owner.request("/api/logs/audit/" + log.id)).json()),
    );
    expect(records).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          after: expect.objectContaining({ slug: "rolling", sourceKind: "url" }),
        }),
      }),
    );
    expect(JSON.stringify(records)).not.toMatch(/PRIVATE_INSTRUCTIONS|PRIVATE_SOURCE|sourceRef/);
  }
});

it("requires create for import and update for overwrite or sync, and blocks Impersonation", async () => {
  for (const [username, permission] of [
    ["creator", PERMISSIONS.AGENT_SKILL_CREATE],
    ["editor", PERMISSIONS.AGENT_SKILL_UPDATE],
  ] as const) {
    const role = await owner.json("/api/roles", "POST", {
      name: username,
      code: "skill_" + username,
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.AGENT_SKILL_LIST, permission],
    });
    const { id } = (await role.json()) as { id: number };
    const user = await h.createUser({
      name: username,
      username,
      email: username + "@example.com",
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
    expect((await owner.json("/api/users/" + user.id, "PATCH", { roleIds: [id] })).status).toBe(
      200,
    );
    const session = await h.signIn(username, "Password123!");
    const source = origin + "/demo.md";
    expect((await session.json(install, "POST", { source, overwrite: true })).status).toBe(403);
    const missingPermission =
      username === "creator"
        ? await session.json(skills + "/demo/sync", "POST")
        : await session.json(install, "POST", { source });
    expect(missingPermission.status).toBe(403);
    const result = await owner.json("/api/users/" + user.id + "/impersonate", "POST");
    expect(result.status).toBe(200);
    const headers = {
      Cookie: result.headers.get("set-cookie")!.split(";")[0]!,
      Origin: TEST_BASE_URL,
      "Content-Type": "application/json",
    };
    const denied = await h.app.request(username === "creator" ? install : skills + "/demo/sync", {
      method: "POST",
      headers,
      body: JSON.stringify({ source }),
    });
    expect(denied.status).toBe(403);
  }
});
it("rejects built-in and inline skills without a remote source", async () => {
  expect(
    (
      await owner.json(skills, "POST", {
        name: "Local",
        slug: "local",
        description: "Local instructions",
        contentMd: "Use this",
        status: "disabled",
        requiredPermissions: [],
      })
    ).status,
  ).toBe(201);
  for (const slug of ["dept-audit-export", "local"])
    expect((await owner.json(skills + "/" + slug + "/sync", "POST")).status).toBe(400);
});
