import type { schema } from "@tenson/db";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import {
  createSafeNetworkFetch,
  isHostAllowlisted,
  resolveSafeNetworkTarget,
} from "../../../lib/infra/ssrf";
import { maxSkillUploadBytes, parseSkillBundle } from "./bundle";

interface SkillSource {
  sourceKind: Exclude<typeof schema.agentSkills.$inferSelect.sourceKind, "inline" | "upload">;
  sourceRef: string;
  url: string;
  subdir?: string;
}

function invalid(): never {
  throw DomainError.badRequest("validation.skillSource");
}

function skillsSh(locator: string): SkillSource {
  const match = /^[\w.-]+\/[\w.-]+\/([\w-]+)$/.exec(locator);
  if (!match) invalid();
  const sourceRef = "skills-sh:" + locator;
  return {
    sourceKind: "skills-sh",
    sourceRef,
    url:
      "https://clawhub.ai/api/v1/skills/" +
      match[1] +
      "/install?" +
      new URLSearchParams({ reference: sourceRef }),
  };
}

function registry(spec: string, skillHub = false): SkillSource {
  const match = /^(?:@?([\w.-]+)\/)?([\w-]+)(?:@([\w.+-]+))?$/.exec(spec);
  if (!match) invalid();
  const [, owner, slug, version] = match;
  const query = new URLSearchParams({ slug: slug! });
  if (owner && !skillHub) query.set("ownerHandle", owner);
  if (version) query.set("version", version);
  if (skillHub) {
    const url = "https://api.skillhub.cn/api/v1/download?" + query;
    return { sourceKind: "skillhub", sourceRef: url, url };
  }
  return {
    sourceKind: "clawhub",
    sourceRef: (owner ? "@" + owner + "/" : "") + slug + (version ? "@" + version : ""),
    url: "https://clawhub.ai/api/v1/download?" + query,
  };
}

function repository(url: URL, sourceKind: "github" | "gitlab"): SkillSource {
  const parts = url.pathname.slice(1).replace(/\/$/, "").split("/");
  const github = sourceKind === "github";
  const project = parts.splice(
    0,
    github ? 2 : parts.includes("-") ? parts.indexOf("-") : parts.length,
  );
  if (!github) parts.shift();
  const repo = project.pop()?.replace(/\.git$/, "");
  if (!repo || !project.length || !project.every(Boolean)) invalid();
  const path = [...project, repo].join("/");
  url.hash = "";
  const sourceRef = url.href;
  const [mode, ref = "HEAD", ...folder] = parts;
  if (mode === "archive" || (github && mode === "releases")) {
    if (parts.length < 2) invalid();
    // GitHub archive links redirect. Resolve the known ZIP endpoint before validating the dial.
    const archive = parts.slice(1).join("/");
    return {
      sourceKind,
      sourceRef,
      url:
        github && mode === "archive" && archive.endsWith(".zip")
          ? "https://codeload.github.com/" + path + "/zip/" + archive.slice(0, -4)
          : sourceRef,
    };
  }
  if (parts.length && (parts.length < 2 || !ref || (mode !== "tree" && mode !== "blob"))) invalid();
  if (mode === "blob" && folder.pop()?.toLowerCase() !== "skill.md") invalid();
  let subdir;
  try {
    subdir = decodeURIComponent(folder.join("/")) || undefined;
  } catch {
    invalid();
  }
  return {
    sourceKind,
    sourceRef,
    subdir,
    url: github
      ? "https://codeload.github.com/" + path + "/zip/" + ref
      : "https://gitlab.com/" + path + "/-/archive/" + ref + "/" + repo + "-" + ref + ".zip",
  };
}

export function parseSkillSource(raw: string): SkillSource {
  const value = raw.trim();
  const knownHost =
    /^(?:www\.)?(?:skills\.sh|(?:api\.)?skillhub\.cn|clawhub\.(?:ai|com)|(?:codeload\.)?github\.com|gitlab\.com)\//i;
  const input = knownHost.test(value) ? "https://" + value : value;
  if (input.startsWith("skills-sh:")) return skillsSh(input.slice(10));
  const url = URL.parse(input);
  if (!url) {
    if (/^[\w.-]+\/[\w.-]+$/.test(input)) throw DomainError.badRequest("errors.skillAmbiguous");
    if (input.includes("/") && !input.startsWith("@")) invalid();
    return registry(input);
  }
  if (!/^https?:\/\//i.test(input) || url.username || url.password) invalid();
  const host = url.hostname.replace(/^www\./, "");
  const parts = url.pathname.slice(1).replace(/\/$/, "");
  if (host === "github.com" || host === "gitlab.com")
    return repository(url, host === "github.com" ? "github" : "gitlab");
  if (host === "codeload.github.com" || /\.(zip|md)$/i.test(url.pathname)) {
    url.hash = "";
    return {
      sourceKind: host === "codeload.github.com" ? "github" : "url",
      sourceRef: url.href,
      url: url.href,
    };
  }
  if (host === "skills.sh") return skillsSh(parts);
  const skillHub = host === "skillhub.cn" || host === "api.skillhub.cn";
  if (!skillHub && host !== "clawhub.ai" && host !== "clawhub.com") invalid();
  if (!skillHub && parts.startsWith("skills-sh/")) return skillsSh(parts.slice(10));
  if (parts === "api/v1/download") {
    const slug = url.searchParams.get("slug");
    if (!slug) invalid();
    const owner = url.searchParams.get("ownerHandle");
    const version = url.searchParams.get("version");
    return registry((owner ? owner + "/" : "") + slug + (version ? "@" + version : ""), skillHub);
  }
  const path = url.pathname.replace(/^\/(?:skills\/)?|\/$/g, "").replace("/skills/", "/");
  const version = url.searchParams.get("version") || url.hash.slice(1);
  return registry(path + (version ? "@" + version : ""), skillHub);
}

export interface SkillSourceOptions {
  allowedHosts?: readonly string[];
  sourceFetch?: typeof fetch;
}

async function download(
  url: string,
  signal: AbortSignal,
  options: SkillSourceOptions,
  federated = false,
) {
  const policy = {
    allowedHosts: options.allowedHosts,
    blockedUrlErrorKey: "errors.skillBlocked",
    invalidUrlErrorKey: "validation.skillSource",
  } as const;
  const initialTarget = await resolveSafeNetworkTarget(url, policy);
  if (
    initialTarget.url.protocol !== "https:" &&
    !isHostAllowlisted(initialTarget.url, options.allowedHosts)
  )
    throw DomainError.badRequest("errors.skillBlocked");
  const request = options.sourceFetch ?? createSafeNetworkFetch({ ...policy, initialTarget });
  const response = await request(url, {
    signal,
    credentials: "omit",
    redirect: "error",
    headers: { "User-Agent": "Tenson-Skill-Importer" },
  });
  if (!response.ok || response.redirected || !response.body) {
    await response.body?.cancel();
    if (federated && response.status === 404)
      throw DomainError.badRequest("errors.skillListingUnavailable");
    throw DomainError.badRequest("errors.skillFetch");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxSkillUploadBytes) throw DomainError.badRequest("errors.skillBundleLimit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

const githubHandoff = z.object({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  commit: z.string().regex(/^[a-f\d]{6,64}$/i),
  path: z.string().optional(),
});
const handoff = z.object({
  ok: z.literal(true).optional(),
  archiveUrl: z.string().optional(),
  downloadUrl: z.string().optional(),
  archive: z.object({ downloadUrl: z.string() }).optional(),
  github: githubHandoff.optional(),
  repo: githubHandoff.shape.repo.optional(),
  commit: githubHandoff.shape.commit.optional(),
  path: z.string().optional(),
  subdir: z.string().optional(),
});

function nextTarget(bytes: Buffer, previous: Pick<SkillSource, "url" | "subdir">) {
  const data = handoff.parse(JSON.parse(bytes.toString()));
  const github = data.github ?? data;
  const path = github.path ?? data.path ?? data.subdir;
  const subdir = path?.replace(/^\/+|\/+$/g, "") || previous.subdir;
  const archive = data.archiveUrl ?? data.downloadUrl ?? data.archive?.downloadUrl;
  if (archive) {
    const url = new URL(archive, previous.url);
    // 注册表也可能返回仓库页面。先转换为归档地址，再由下一跳独立验证网络目标。
    const host = url.hostname.replace(/^www\./, "");
    if (host === "github.com" || host === "gitlab.com") {
      const resolved = parseSkillSource(url.href);
      return { url: resolved.url, subdir: resolved.subdir ?? subdir };
    }
    return { url: url.href, subdir };
  }
  if (!github.repo || !github.commit) invalid();
  return { url: "https://codeload.github.com/" + github.repo + "/zip/" + github.commit, subdir };
}

export async function fetchSkillBundle(
  raw: string,
  requestSignal: AbortSignal,
  options: SkillSourceOptions,
) {
  const { sourceKind, sourceRef, url, subdir } = parseSkillSource(raw);
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(30_000)]);
  try {
    let target = { url, subdir };
    let bytes = await download(url, signal, options, sourceKind === "skills-sh");
    for (let hops = 0; bytes.toString("utf8", 0, 64).trimStart().startsWith("{"); hops++) {
      if (hops >= 3) throw DomainError.badRequest("errors.skillFetch");
      target = nextTarget(bytes, target);
      bytes = await download(target.url, signal, options);
    }
    const filename = bytes[0] === 0x50 && bytes[1] === 0x4b ? "bundle.zip" : "SKILL.md";
    return {
      ...parseSkillBundle(filename, bytes, { subdir: target.subdir }),
      sourceKind,
      sourceRef,
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw DomainError.badRequest("errors.skillFetch");
  }
}
