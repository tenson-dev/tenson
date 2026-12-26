import { addAbortListener } from "node:events";
import { extname } from "node:path";

import pLimit from "p-limit";

import type { WorkerEnv } from "../../../../env";
import { createSafeNetworkFetch } from "../../../../lib/infra/ssrf";
import { DEFAULT_MAX_IMPORT_TOTAL_CHARS } from "../../../excel/import";
import { docling } from "./docling";
import {
  DEFAULT_PARSER_TIMEOUT_MS,
  DEFAULT_PARSER_CONCURRENCY,
  readSource,
  ParserFailure,
  type DocumentParser,
  type ParserInput,
} from "./index";
import { mineru } from "./mineru";
import { paddleOcrVl } from "./paddleocr-vl";

const adapters = { docling, mineru, "paddleocr-vl": paddleOcrVl };

type Options = Pick<
  WorkerEnv,
  "KNOWLEDGE_PARSER_PROVIDER" | "KNOWLEDGE_PARSER_URL" | "KNOWLEDGE_PARSER_API_KEY"
> & {
  timeoutMs?: number;
  concurrency?: number;
};

export function createDocumentParser(options: Options): DocumentParser | undefined {
  const {
    KNOWLEDGE_PARSER_PROVIDER: provider,
    KNOWLEDGE_PARSER_URL: url,
    KNOWLEDGE_PARSER_API_KEY: key,
    timeoutMs = DEFAULT_PARSER_TIMEOUT_MS,
    concurrency = DEFAULT_PARSER_CONCURRENCY,
  } = options;
  if (!provider) return;
  const base = url && URL.parse(url);
  if (
    !base ||
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error(
      "KNOWLEDGE_PARSER_URL must be an HTTP(S) base URL without credentials, query or fragment",
    );
  const adapter = adapters[provider];
  const endpoint = base.href.replace(/\/$/, "") + adapter.path;
  // Only the operator sets this endpoint. Permit its private address while retaining DNS pinning and redirect rejection.
  const send = createSafeNetworkFetch({ allowedHosts: [base.host] });
  const limit = pLimit(concurrency);

  async function request(input: ParserInput, signal: AbortSignal) {
    signal.throwIfAborted();
    const bytes = await readSource(input);
    const file = new File([new Uint8Array(bytes)], "document" + extname(input.file.originalName), {
      type: input.file.mimeType,
    });
    const headers = new Headers();
    if (key) adapter.applyAuth(headers, key);
    const body = await adapter.body(file, input.pages);
    if (typeof body === "string") headers.set("content-type", "application/json");
    // Construct Request first to retain the platform-generated multipart boundary.
    const res = await send(new Request(endpoint, { method: "POST", headers, body, signal }));
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new ParserFailure("parser_unavailable");
    }
    let size = 0;
    const parts: Uint8Array[] = [];
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > 4 * DEFAULT_MAX_IMPORT_TOTAL_CHARS) throw new ParserFailure("parser_unavailable");
      parts.push(chunk);
    }
    const blocks = adapter.blocks(JSON.parse(Buffer.concat(parts).toString("utf8")), input.pages);
    return { blocks };
  }
  return {
    supports: adapter.supports,
    parse: (input) =>
      limit(async () => {
        const signal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
        const aborted = Promise.withResolvers<never>();
        using _ = addAbortListener(signal, () => aborted.reject(signal.reason));
        try {
          return await Promise.race([request(input, signal), aborted.promise]);
        } catch {
          // Validation errors can contain the upstream response. Do not retain a cause.
          throw new ParserFailure("parser_unavailable");
        }
      }),
  };
}
