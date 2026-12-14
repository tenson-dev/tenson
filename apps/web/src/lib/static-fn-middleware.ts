import { createMiddleware, type FunctionClientResultWithContext } from "@tanstack/react-start";

import { withBasePath } from "@/lib/base-path";

const STATIC_CACHE_PREFIX = "/__tsr/staticServerFnCache/";

async function sha256Hex(message: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function stableJson(value: unknown): string {
  const replacer = (_key: string, current: unknown) => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return current;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(current as Record<string, unknown>).toSorted()) {
      sorted[key] = (current as Record<string, unknown>)[key];
    }
    return sorted;
  };
  return JSON.stringify(value ?? "", replacer);
}

async function cacheUrl(functionId: string, data: unknown): Promise<string> {
  const hash = await sha256Hex(`${functionId}__${stableJson(data)}`);
  return `${STATIC_CACHE_PREFIX}${hash}.json`;
}

interface StaticCacheEntry {
  result: unknown;
  context?: Record<string, unknown>;
}

export const staticFunctionMiddleware = createMiddleware({ type: "function" })
  .client(async (ctx) => {
    if (import.meta.env.PROD && typeof document !== "undefined") {
      const url = withBasePath(await cacheUrl(ctx.serverFnMeta.id, ctx.data));
      const response = await fetch(url, { method: "GET" });
      if (!response.ok) {
        throw new Error(
          `Failed to fetch static server function cache: ${url} (${response.status})`,
        );
      }
      const cached = (await response.json()) as StaticCacheEntry;
      const baseContext =
        ctx.context && typeof ctx.context === "object"
          ? (ctx.context as Record<string, unknown>)
          : {};
      return {
        result: cached.result,
        context: {
          ...baseContext,
          ...cached.context,
        },
      } as unknown as FunctionClientResultWithContext<unknown, undefined, undefined>;
    }
    return ctx.next();
  })
  .server(async (ctx) => {
    const response = await ctx.next();
    if (import.meta.env.PROD && process.env.TSS_CLIENT_OUTPUT_DIR) {
      const [{ mkdir, writeFile }, path] = await Promise.all([
        import("node:fs/promises"),
        import("node:path"),
      ]);
      const url = await cacheUrl(ctx.serverFnMeta.id, ctx.data);
      const filePath = path.join(process.env.TSS_CLIENT_OUTPUT_DIR, url);
      await mkdir(path.dirname(filePath), { recursive: true });
      const sendContext = (ctx as { sendContext?: Record<string, unknown> }).sendContext;
      const payload: StaticCacheEntry = {
        result: (response as { result?: unknown }).result,
        context: sendContext,
      };
      await writeFile(filePath, JSON.stringify(payload), "utf8");
    }
    return response;
  });
