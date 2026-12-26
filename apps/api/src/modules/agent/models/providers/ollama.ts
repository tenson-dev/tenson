import { z } from "@hono/zod-openapi";

import { DomainError } from "../../../../lib/errors";
import { createSafeNetworkFetch } from "../../../../lib/infra/ssrf";
import { recordAuditDiff } from "../../../../middlewares/audit";
import { modelRequest } from "../connection";

const tags = z.object({
  models: z.array(
    z.object({
      name: z.string().min(1),
      size: z.int().nonnegative(),
      modified_at: z.iso.datetime({ offset: true }),
    }),
  ),
});
const version = z.object({ version: z.string().min(1) });
export const ollamaStatus = z
  .object({
    address: z.string(),
    version: z.string().nullable(),
    models: tags.shape.models,
  })
  .openapi("OllamaStatus");

// 只允许官方模型库的 [namespace/]model[:tag]，不能让浏览器指定下载服务器。
export const pullBody = z.strictObject({
  model: z
    .string()
    .trim()
    .max(256)
    .regex(/^(?:[\w-]+\/)?[\w-][\w.-]*(?::[\w-][\w.-]*)?$/),
});

export function createOllamaService(address: string) {
  const allowedHosts = [new URL(address).host];
  const send = createSafeNetworkFetch({ allowedHosts });
  return {
    async status(signal: AbortSignal) {
      const read = modelRequest(allowedHosts, signal);
      try {
        const [info, installed] = await Promise.all([
          read(new Request(address + "/api/version"), 4096).then((data) => version.parse(data)),
          read(new Request(address + "/api/tags"), 4 * 1024 * 1024).then((data) =>
            tags.parse(data),
          ),
        ]);
        return { address, version: info.version, models: installed.models };
      } catch {
        signal.throwIfAborted();
        return { address, version: null, models: [] };
      }
    },
    async pull(model: string, signal: AbortSignal) {
      // 下载可能持续数十分钟。透传进度流，让浏览器断开时同步取消上游请求。
      recordAuditDiff({ meta: { operation: "pull", model } });
      const response = await send(address + "/api/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, stream: true }),
        signal,
      }).catch(() => {
        throw DomainError.badRequest("errors.ollamaPullFailed");
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw DomainError.badRequest("errors.ollamaPullFailed");
      }
      return response.body;
    },
  };
}
