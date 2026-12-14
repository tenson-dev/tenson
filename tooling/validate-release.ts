import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Strict SemVer 2.0.0 core + optional prerelease (without "+build" metadata so Git tags,
// package.json versions, and OCI/GHCR container tags share a single valid identifier).
export const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u;

export const STRICT_RELEASE_TAG_RE =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/u;

export interface ReleaseValidationInput {
  tag: string;
  packageVersion: string;
  changelog: string;
}

export interface ReleaseValidationResult {
  tag: string;
  version: string;
  prerelease: boolean;
  notes: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function validateReleaseMetadata(input: ReleaseValidationInput): ReleaseValidationResult {
  const { tag, packageVersion, changelog } = input;
  if (!STRICT_RELEASE_TAG_RE.test(tag)) {
    throw new Error(
      `Invalid SemVer 2.0.0 release tag (expected vMAJOR.MINOR.PATCH[-PRERELEASE] without +build metadata): ${tag}`,
    );
  }

  const version = tag.slice(1);
  if (!STRICT_SEMVER_RE.test(packageVersion) || packageVersion !== version) {
    throw new Error(`Tag version ${version} does not match package.json version ${packageVersion}`);
  }

  const sectionRe = new RegExp(
    `^## \\[${escapeRegExp(version)}\\][^\\n]*\\n([\\s\\S]*?)(?=^## \\[|(?![\\s\\S]))`,
    "mu",
  );
  const match = sectionRe.exec(changelog);
  const notes = match?.[1]?.trim();
  if (!notes) {
    throw new Error(`CHANGELOG.md is missing a non-empty section for [${version}]`);
  }

  return {
    tag,
    version,
    prerelease: version.includes("-"),
    notes: `${notes}\n`,
  };
}

if (import.meta.main) {
  const rootDir = resolve(process.env.RELEASE_ROOT || process.cwd());
  const tag = (process.env.TAG || process.env.REF_NAME || process.env.GITHUB_REF_NAME || "").trim();
  const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8")) as {
    version?: string;
  };
  const changelog = readFileSync(resolve(rootDir, "CHANGELOG.md"), "utf8");

  const result = validateReleaseMetadata({
    tag,
    packageVersion: pkg.version ?? "",
    changelog,
  });

  const notesPath = resolve(rootDir, process.env.RELEASE_NOTES_PATH || "release-notes.md");
  writeFileSync(notesPath, result.notes, "utf8");

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `tag=${result.tag}\nversion=${result.version}\nprerelease=${String(result.prerelease)}\n`,
      "utf8",
    );
  }
}
