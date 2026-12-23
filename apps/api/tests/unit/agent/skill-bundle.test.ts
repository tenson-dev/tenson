import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";

import { parseSkillBundle } from "../../../src/modules/agent/skills/bundle";

const skill = strToU8(`---
name: weekly-check
description: Check activity
license: MIT
compatibility: Local
metadata:
  version: "1.2"
---
Check the report.`);

it("imports a Markdown Skill with portable metadata and preserves the original bytes", () => {
  expect(parseSkillBundle("guide.md", skill)).toMatchObject({
    slug: "weekly-check",
    description: "Check activity",
    contentMd: "Check the report.",
    version: "1.2",
    license: "MIT",
    compatibility: "Local",
    fileCount: 1,
    hasScripts: false,
    files: [
      {
        path: "SKILL.md",
        kind: "skill",
        isText: true,
        content: Buffer.from(skill),
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ],
  });
});

it("normalizes one archive root, retaining scripts and binary assets with an order-independent digest", () => {
  const entries = {
    "SKILL.md": skill,
    "references/example.md": strToU8("Example"),
    "assets/image.bin": new Uint8Array([255, 0, 1]),
    "scripts/run.py": strToU8("print(1)"),
    LICENSE: strToU8("MIT"),
  };
  const wrapped = parseSkillBundle(
    "guide.zip",
    zipSync({ guide: entries, "__MACOSX/._guide": skill, ".DS_Store": skill }),
  );
  expect(wrapped).toMatchObject({
    fileCount: 5,
    hasScripts: true,
    bundleSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    files: [
      { path: "LICENSE", kind: "other" },
      { path: "SKILL.md", kind: "skill" },
      { path: "assets/image.bin", kind: "asset", isText: false, content: Buffer.from([255, 0, 1]) },
      { path: "references/example.md", kind: "reference" },
      { path: "scripts/run.py", kind: "script", sizeBytes: 8 },
    ],
  });
  expect(
    parseSkillBundle("guide.zip", zipSync(Object.fromEntries(Object.entries(entries).reverse())))
      .bundleSha256,
  ).toBe(wrapped.bundleSha256);
});

it.each([
  "../escape",
  "/absolute",
  "C:/outside",
  "assets/../file",
  "a\\b",
  "./file",
  "a//file",
  "a\nb",
  "a\rb",
  "a\x1bb",
  "a\u200bb",
])("rejects unsafe path %s before removing a root", (path) => {
  expect(() => parseSkillBundle("s.zip", zipSync({ "SKILL.md": skill, [path]: skill }))).toThrow(
    expect.objectContaining({ messageKey: "errors.skillUnsafePath" }),
  );
});

it("rejects symbolic links even when their target is inside the bundle", () => {
  const zip = zipSync({
    "SKILL.md": skill,
    "assets/link": [strToU8("SKILL.md"), { os: 3, attrs: 0o120777 << 16 }],
  });
  expect(() => parseSkillBundle("s.zip", zip)).toThrow(
    expect.objectContaining({ messageKey: "errors.skillUnsafePath" }),
  );
});

it("enforces upload, entry, expanded file and total byte budgets", () => {
  const mib = 1024 * 1024;
  const asset = new Uint8Array(5 * mib);
  for (const zip of [
    new Uint8Array(10 * mib + 1),
    zipSync({
      "SKILL.md": skill,
      ...Object.fromEntries(Array.from({ length: 256 }, (_, i) => [String(i), skill])),
    }),
    zipSync({ "SKILL.md": skill, large: new Uint8Array(5 * mib + 1) }),
    zipSync({ "SKILL.md": skill, a: asset, b: asset, c: asset, d: asset }),
  ])
    expect(() => parseSkillBundle("s.zip", zip)).toThrow(
      expect.objectContaining({ messageKey: "errors.skillBundleLimit" }),
    );
});

it.each([
  ["s.zip", strToU8("invalid"), "errors.skillArchive"],
  ["s.zip", zipSync({ "README.md": skill }), "errors.skillMissingDocument"],
  ["s.txt", skill, "validation.skillFile"],
  ["s.md", strToU8("no header"), "errors.skillInvalidDocument"],
  [
    "s.md",
    strToU8("---\nname: bad--name\ndescription: Test\n---\nbody"),
    "errors.skillInvalidDocument",
  ],
  [
    "s.md",
    strToU8("---\nname: dept-audit-export\ndescription: Test\n---\nbody"),
    "validation.reservedSkillSlug",
  ],
] as const)("reports invalid %s input with a localized reason (#%#)", (name, bytes, messageKey) => {
  expect(() => parseSkillBundle(name, bytes)).toThrow(
    expect.objectContaining({ status: 400, messageKey }),
  );
});

it("rejects a file used as the parent of another file", () => {
  const archive = zipSync({ "SKILL.md": skill, assets: skill, "assets/guide.txt": skill });
  expect(() => parseSkillBundle("guide.zip", archive)).toThrow(
    expect.objectContaining({ messageKey: "errors.skillUnsafePath" }),
  );
});
