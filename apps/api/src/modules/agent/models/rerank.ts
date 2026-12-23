import { z } from "zod";

import {
  connectionBase,
  modelHeaders,
  modelRequest,
  InvalidModelResponse,
  type RemoteConnection,
} from "./connection";

const ranked = z.object({
  results: z.array(z.object({ index: z.int().nonnegative(), relevance_score: z.number() })),
  usage: z.object({ total_tokens: z.int().nonnegative().optional() }).nullish(),
});

export async function rerank(
  target: RemoteConnection & { name: string },
  hosts: readonly string[],
  signal: AbortSignal | undefined,
  query: string,
  documents: string[],
  limit = documents.length,
) {
  const headers = modelHeaders(target);
  headers.set("content-type", "application/json");
  const request = new Request(connectionBase(target, hosts) + "/rerank", {
    method: "POST",
    headers,
    body: JSON.stringify({ model: target.name, query, documents, top_n: limit }),
  });
  const { results, usage } = ranked.parse(await modelRequest(hosts, signal)(request, 1024 * 1024));
  // Never accept text echoed by a gateway or apply a partial permutation.
  if (
    results.length !== limit ||
    results.some((row) => row.index >= documents.length) ||
    new Set(results.map((row) => row.index)).size !== limit
  )
    throw new InvalidModelResponse();
  return {
    results: results.map(({ index, relevance_score }) => ({ index, score: relevance_score })),
    tokens: usage?.total_tokens,
  };
}
