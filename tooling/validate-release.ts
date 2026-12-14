import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { remark } from "remark";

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

interface MdastNode {
  type: string;
  depth?: number;
  children?: MdastNode[];
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
}

const changelogParser = remark();
const VERSION_HEADING_BRACKET_RE = /^##\s+\[([^\]]+)\]/u;

function extractVersionHeadingLabel(node: MdastNode, changelog: string): string | null {
  if (node.type !== "heading" || node.depth !== 2) {
    return null;
  }
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== "number" || typeof end !== "number") {
    return null;
  }
  const rawHeading = changelog.slice(start, end).trim();
  const match = VERSION_HEADING_BRACKET_RE.exec(rawHeading);
  return match?.[1] ?? null;
}

function extractChangelogSection(changelog: string, version: string): string | null {
  const tree = changelogParser.parse(changelog) as unknown as MdastNode;
  const blocks = tree.children ?? [];

  let targetIndex = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    if (extractVersionHeadingLabel(blocks[i]!, changelog) === version) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) {
    return null;
  }

  const targetEndOffset = blocks[targetIndex]?.position?.end?.offset;
  if (typeof targetEndOffset !== "number") {
    return null;
  }

  let nextSectionStartOffset = changelog.length;
  for (let i = targetIndex + 1; i < blocks.length; i += 1) {
    const candidate = blocks[i]!;
    if (
      (candidate.type === "heading" && candidate.depth === 1) ||
      extractVersionHeadingLabel(candidate, changelog) !== null
    ) {
      const start = candidate.position?.start?.offset;
      if (typeof start === "number") {
        nextSectionStartOffset = start;
        break;
      }
    }
  }

  const notes = changelog.slice(targetEndOffset, nextSectionStartOffset).trim();
  return notes.length > 0 ? notes : null;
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

  const notes = extractChangelogSection(changelog, version);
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
