import { spawnSync } from "node:child_process";

export function createLastModifiedResolver(docsDir: string) {
  function git(...args: string[]) {
    const result = spawnSync("git", args, { cwd: docsDir, encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() || undefined : undefined;
  }

  // 浅克隆会把边界提交误当成整批文档的修改时间，只有确认历史完整时才查询文件。
  const hasFullHistory = git("rev-parse", "--is-shallow-repository") === "false";
  const dates = new Map<string, string | undefined>();

  return (filePath: string, lastModified?: unknown) => {
    if (typeof lastModified === "string") return lastModified;
    if (!hasFullHistory) return undefined;
    // 按文件查询才能计入合并提交中手动修订的内容，MDX 多次编译时复用同一结果。
    if (!dates.has(filePath)) {
      dates.set(filePath, git("log", "-1", "--format=%cI", "--", filePath));
    }
    return dates.get(filePath);
  };
}
