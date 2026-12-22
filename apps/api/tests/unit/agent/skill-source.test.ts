import { strToU8, zipSync } from "fflate";
import { expect, it, vi } from "vitest";

import { parseSkillBundle } from "../../../src/modules/agent/skills/bundle";
import { fetchSkillBundle, parseSkillSource } from "../../../src/modules/agent/skills/source";

it("normalizes versioned and owner-qualified ClawHub sources for repeatable sync", () => {
  for (const raw of [" my-skill@1.2.0 ", "https://clawhub.ai/skills/my-skill?version=1.2.0"]) {
    expect(parseSkillSource(raw)).toMatchObject({
      sourceKind: "clawhub",
      sourceRef: "my-skill@1.2.0",
      url: "https://clawhub.ai/api/v1/download?slug=my-skill&version=1.2.0",
    });
  }
  expect(parseSkillSource("my-skill").url).toBe("https://clawhub.ai/api/v1/download?slug=my-skill");
  for (const raw of ["@alice/my-skill", "https://clawhub.com/alice/skills/my-skill/"]) {
    expect(parseSkillSource(raw)).toMatchObject({
      sourceRef: "@alice/my-skill",
      url: "https://clawhub.ai/api/v1/download?slug=my-skill&ownerHandle=alice",
    });
  }
});
it("rejects ambiguous names, credentials, unsupported protocols and unknown pages", () => {
  for (const raw of [
    "owner/repo",
    "ftp://example.org/demo.zip",
    "file:///etc/demo.md",
    "https://user:pass@example.org/demo.md",
    "https://example.org/demo",
    "",
    "skills-sh:wrong/id",
  ]) {
    expect(() => parseSkillSource(raw)).toThrow(
      expect.objectContaining({
        status: 400,
        messageKey: raw === "owner/repo" ? "errors.skillAmbiguous" : "validation.skillSource",
      }),
    );
  }
});
it("maps marketplace pages to the anonymous download or federated install API", () => {
  const download = "https://api.skillhub.cn/api/v1/download?slug=demo&version=2.0.0";
  for (const raw of ["https://skillhub.cn/skills/owner/demo@2.0.0", download]) {
    expect(parseSkillSource(raw)).toMatchObject({ sourceKind: "skillhub", url: download });
  }
  for (const raw of [
    "skills-sh:org/repo/demo",
    "https://skills.sh/org/repo/demo",
    "https://clawhub.ai/skills-sh/org/repo/demo",
  ]) {
    expect(parseSkillSource(raw)).toEqual({
      sourceKind: "skills-sh",
      sourceRef: "skills-sh:org/repo/demo",
      url: "https://clawhub.ai/api/v1/skills/demo/install?reference=skills-sh%3Aorg%2Frepo%2Fdemo",
    });
  }
});
it("resolves repository roots, folders, documents and archive URLs without losing the ref", () => {
  const github = "https://github.com/org/repo",
    gitlab = "https://gitlab.com/org/group/repo";
  const codeload = "https://codeload.github.com/org/repo/zip/";
  for (const [raw, sourceKind, url, subdir] of [
    [github, "github", codeload + "HEAD"],
    [github + "/tree/main/a%20b/c", "github", codeload + "main", "a b/c"],
    [github + "/blob/abc/tools/SKILL.md", "github", codeload + "abc", "tools"],
    [github + "/archive/refs/heads/main.zip", "github", codeload + "refs/heads/main"],
    [
      github + "/releases/download/v1/demo.zip",
      "github",
      github + "/releases/download/v1/demo.zip",
    ],
    [codeload + "main", "github", codeload + "main"],
    [gitlab, "gitlab", gitlab + "/-/archive/HEAD/repo-HEAD.zip"],
    [gitlab + "/-/tree/v1/tools", "gitlab", gitlab + "/-/archive/v1/repo-v1.zip", "tools"],
    [gitlab + "/-/blob/v1/tools/SKILL.md", "gitlab", gitlab + "/-/archive/v1/repo-v1.zip", "tools"],
    [gitlab + "/-/archive/v1/demo.zip", "gitlab", gitlab + "/-/archive/v1/demo.zip"],
    ["http://example.org/demo.md#docs", "url", "http://example.org/demo.md"],
    ["https://example.org/demo.zip", "url", "https://example.org/demo.zip"],
  ] as const) {
    const parsed = parseSkillSource(raw);
    expect(parsed).toMatchObject({ sourceKind, url });
    expect(parsed.subdir).toBe(subdir);
    expect(parseSkillSource(parsed.sourceRef)).toEqual(parsed);
  }
});
it("extracts only the requested skill, ignoring sibling documents and their file counts", () => {
  for (const prefix of ["repo-main/", ""]) {
    const bytes = zipSync({
      [prefix + "skills/demo/SKILL.md"]: strToU8(
        "---\nname: demo\ndescription: Demo\n---\n\nRead me.",
      ),
      [prefix + "skills/demo/assets/icon.png"]: new Uint8Array([1, 2]),
      [prefix + "skills/demo-other/SKILL.md"]: strToU8("invalid"),
      ...Object.fromEntries(
        Array.from({ length: 260 }, (_, i) => [prefix + "other/" + i, strToU8("x")]),
      ),
    });
    const bundle = parseSkillBundle("repo.zip", bytes, { subdir: "skills/demo" });
    expect(bundle.files.map((file) => file.path)).toEqual(["SKILL.md", "assets/icon.png"]);
    expect(() => parseSkillBundle("repo.zip", bytes, { subdir: "missing" })).toThrow();
  }
});

it("recognizes links pasted without a scheme only on known ecosystem hosts", () => {
  for (const link of [
    "skills.sh/org/repo/demo",
    "github.com/org/repo",
    "gitlab.com/group/project",
    "skillhub.cn/skills/demo",
    "clawhub.com/owner/demo",
  ]) {
    expect(parseSkillSource(link)).toEqual(parseSkillSource("https://" + link));
  }
  expect(() => parseSkillSource("example.org/repo/demo.zip")).toThrow();
});

it("requires HTTPS on direct downloads and JSON handoffs unless the destination is allowlisted", async () => {
  const signal = new AbortController().signal;
  const url = "http://93.184.216.34/demo.md";
  const sourceFetch = vi.fn<typeof fetch>(async (input) =>
    input === url
      ? new Response("---\nname: demo\ndescription: Demo\n---\n\nRead me.")
      : Response.json({ downloadUrl: url }),
  );
  const blocked = { status: 400, messageKey: "errors.skillBlocked" };
  await expect(fetchSkillBundle(url, signal, { sourceFetch })).rejects.toMatchObject(blocked);
  expect(sourceFetch).not.toHaveBeenCalled();
  await expect(
    fetchSkillBundle("https://93.184.216.34/demo.zip", signal, { sourceFetch }),
  ).rejects.toMatchObject(blocked);
  expect(sourceFetch).toHaveBeenCalledTimes(1);
  await expect(
    fetchSkillBundle(url, signal, { sourceFetch, allowedHosts: ["93.184.216.34:80"] }),
  ).resolves.toMatchObject({ slug: "demo" });
});
