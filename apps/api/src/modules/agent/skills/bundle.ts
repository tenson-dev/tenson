import { isUtf8 } from "node:buffer";
import { hash } from "node:crypto";

import { assertSafeResourcePath, parseSkill, validateSkill } from "@tanstack/ai-skills";
import { departmentAuditSkill, scheduleSkill } from "@tenson/agent/server";
import type { schema } from "@tenson/db";
import { Unzip, UnzipInflate, unzipSync } from "fflate";

import { DomainError } from "../../../lib/errors";

function classify(path: string): (typeof schema.agentSkillFiles.$inferInsert)["kind"] {
  if (path === "SKILL.md") return "skill";
  if (path.startsWith("references/")) return "reference";
  if (path.startsWith("assets/")) return "asset";
  if (path.startsWith("scripts/")) return "script";
  return "other";
}

const mib = 1024 * 1024;
export const maxSkillUploadBytes = 10 * mib;
// HTTP 和幂等指纹使用同一请求上限，给上传文件之外的表单字段和分隔符留出空间。
export const maxSkillRequestBytes = maxSkillUploadBytes + 64 * 1024;
const maxFileBytes = 5 * mib;
function checkLimit(exceeded: boolean) {
  if (exceeded) throw DomainError.badRequest("errors.skillBundleLimit");
}

function readArchive(bytes: Uint8Array, subdir?: string) {
  const sizes = new Map<string, number>();
  let total = 0;
  let count = 0;
  // 中央目录保留 Unix 文件类型，先拒绝链接，再按本地条目流式解压并核对实际字节。
  unzipSync(bytes, {
    filter({ name, attrs, originalSize }) {
      const directory = name.endsWith("/");
      const path = directory ? name.slice(0, -1) : name;
      const type = attrs >>> 28;
      try {
        assertSafeResourcePath(path);
      } catch {
        throw DomainError.badRequest("errors.skillUnsafePath");
      }
      if (
        (type && type !== (directory ? 4 : 8)) ||
        Buffer.byteLength(path) > 1024 ||
        /[\\:\p{Cc}\p{Cf}]/u.test(path) ||
        path.split("/").some((part) => !part || part === ".") ||
        sizes.has(name)
      ) {
        throw DomainError.badRequest("errors.skillUnsafePath");
      }
      sizes.set(name, originalSize);
      return false;
    },
  });
  // ZIP 允许省略目录条目，需要在收齐路径后识别同一路径既是文件又是目录的情况。
  for (const name of sizes.keys()) {
    for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) {
      if (sizes.has(name.slice(0, i))) throw DomainError.badRequest("errors.skillUnsafePath");
    }
  }
  // 先验证整包路径，再只解压目标目录。仓库根目录可能有一层归档前缀。
  const paths = [...sizes.keys()].filter(
    (path) =>
      !path.endsWith("/") &&
      !path.startsWith("__MACOSX/") &&
      !/(^|\/)(\.DS_Store|Thumbs\.db|\._[^/]+)$/.test(path),
  );
  const root = paths[0]?.split("/")[0] + "/";
  const wrapper = paths.every((path) => path.startsWith(root)) ? root : "";
  const prefix = subdir ? (sizes.has(subdir + "/SKILL.md") ? "" : wrapper) + subdir + "/" : wrapper;
  let selected = 0;
  for (const [path, size] of sizes) {
    if (subdir && !path.startsWith(prefix)) continue;
    if (!path.endsWith("/")) count++;
    total += size;
    checkLimit(count > 256 || ++selected > 512 || size > maxFileBytes || total > 20 * mib);
  }
  const entries = new Map<string, Buffer>();
  const unzip = new Unzip((entry) => {
    const size = sizes.get(entry.name);
    if (size === undefined) throw DomainError.badRequest("errors.skillArchive");
    if (subdir && !entry.name.startsWith(prefix)) {
      sizes.delete(entry.name);
      return;
    }
    const chunks: Uint8Array[] = [];
    let written = 0;
    entry.ondata = (error, chunk, final) => {
      if (error) throw error;
      written += chunk.length;
      if (written > size || (final && written !== size))
        throw DomainError.badRequest("errors.skillArchive");
      chunks.push(chunk);
      if (final) {
        sizes.delete(entry.name);
        if (!entry.name.endsWith("/")) entries.set(entry.name, Buffer.concat(chunks));
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    unzip.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  }
  if (sizes.size) throw DomainError.badRequest("errors.skillArchive");
  return paths
    .filter((path) => entries.has(path))
    .sort()
    .map((path) => describeFile(path.slice(prefix.length), entries.get(path)!));
}

function describeFile(path: string, content: Buffer) {
  return {
    path,
    kind: classify(path),
    content,
    sizeBytes: content.length,
    isText: isUtf8(content) && !content.includes(0),
    sha256: hash("sha256", content),
  };
}

function extract(bytes: Uint8Array, subdir?: string) {
  try {
    return readArchive(bytes, subdir);
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw DomainError.badRequest("errors.skillArchive");
  }
}

// 哈希只取排序后的路径和内容摘要，不受归档时间、压缩级别或包装目录影响。
export function bundleDigest(files: readonly { path: string; sha256: string }[]) {
  return hash("sha256", JSON.stringify(files.map(({ path, sha256 }) => [path, sha256])));
}

export function parseSkillBundle(
  filename: string,
  bytes: Uint8Array,
  { subdir }: { subdir?: string } = {},
) {
  const zip = filename.toLowerCase().endsWith(".zip");
  if (!zip && !filename.toLowerCase().endsWith(".md"))
    throw DomainError.badRequest("validation.skillFile");
  checkLimit(bytes.length > (zip ? maxSkillUploadBytes : maxFileBytes));
  const files = zip ? extract(bytes, subdir) : [describeFile("SKILL.md", Buffer.from(bytes))];
  const document = files.find((file) => file.kind === "skill");
  if (!document) throw DomainError.badRequest("errors.skillMissingDocument");
  if (!document.isText) throw DomainError.badRequest("errors.skillInvalidDocument");
  let parsed;
  try {
    parsed = parseSkill(document.content.toString(), { strict: true });
  } catch {
    throw DomainError.badRequest("errors.skillInvalidDocument");
  }
  const { metadata, body } = parsed;
  if (metadata.name === departmentAuditSkill || metadata.name === scheduleSkill)
    throw DomainError.badRequest("validation.reservedSkillSlug");
  if (
    !validateSkill(metadata).ok ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(metadata.name) ||
    !metadata.description.trim() ||
    !body
  )
    throw DomainError.badRequest("errors.skillInvalidDocument");
  return {
    slug: metadata.name,
    name: metadata.name,
    description: metadata.description,
    contentMd: body,
    license: metadata.license ?? null,
    compatibility: metadata.compatibility ?? null,
    version: metadata.metadata?.version ?? null,
    fileCount: files.length,
    bundleSha256: bundleDigest(files),
    hasScripts: files.some((file) => file.kind === "script"),
    files,
  };
}
