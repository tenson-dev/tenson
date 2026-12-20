import { createHash } from "node:crypto";

import type { AgentMeter } from "@tenson/agent/server";
import type { schema } from "@tenson/db";
import { estimateTokenCost, type Usage } from "@tenson/metering";
import { ERROR_CODES } from "@tenson/shared";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import {
  connectionBase,
  modelHeaders,
  modelRequest,
  type ModelAccess,
  InvalidModelResponse,
} from "../models/connection";

const response = z.object({
  data: z.array(
    z.object({ index: z.int().nonnegative(), embedding: z.array(z.number()).min(1).max(16000) }),
  ),
  usage: z.object({ total_tokens: z.int().nonnegative() }).optional(),
});

export function knowledgeEmbedding(
  access: ModelAccess,
  connection: typeof schema.agentModelConnections.$inferSelect,
  {
    id: modelId,
    name: model,
    inputPricePerMillion,
  }: Pick<typeof schema.agentModels.$inferSelect, "id" | "name" | "inputPricePerMillion">,
  meter: AgentMeter | undefined,
) {
  const target = access.remote(connection);
  const hosts = access.hostsFor(target);
  const endpoint = connectionBase(target, hosts) + "/embeddings";
  const headers = modelHeaders(target);
  headers.set("content-type", "application/json");
  return async (
    input: string[],
    owner: Pick<Usage, "userId" | "deptId" | "apiKeyId">,
    signal: AbortSignal,
  ) => {
    const usage: Usage = {
      ...owner,
      metricCode: "ai.requests",
      quantity: 1n,
      metadata: { activity: "knowledge.embed" },
    };
    const decision = await meter?.admit(usage);
    if (decision?.status === 402)
      throw new DomainError(402, ERROR_CODES.RATE_LIMITED, "errors.quotaExceeded");
    if (decision?.status === 429)
      throw new DomainError(429, ERROR_CODES.RATE_LIMITED, "errors.quotaRetry", {
        retryAfter: decision.retryAfter,
      });
    signal.throwIfAborted();
    await meter?.record(usage);
    const raw = await modelRequest(hosts, signal)(
      new Request(endpoint, { method: "POST", headers, body: JSON.stringify({ input, model }) }),
      8 * 1024 * 1024,
    );
    const { data, usage: tokens } = response.parse(raw);
    if (tokens)
      await meter?.record({
        ...usage,
        metricCode: "ai.tokens",
        quantity: BigInt(tokens.total_tokens),
        estimatedCostMicroUsd: estimateTokenCost(
          { promptTokens: tokens.total_tokens, completionTokens: 0 },
          { inputPricePerMillion, outputPricePerMillion: null },
        ),
        metadata: { ...usage.metadata, modelId, inputPricePerMillion },
      });
    data.sort((a, b) => a.index - b.index);
    const dimension = data[0]?.embedding.length;
    if (
      data.length !== input.length ||
      data.some(
        (v, i) =>
          v.index !== i || v.embedding.length !== dimension || !v.embedding.some((x) => x !== 0),
      )
    )
      throw new InvalidModelResponse();
    // A credential rotation alone does not change the embedding space.
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([endpoint, target.gatewayId, target.accountId, model, dimension]))
      .digest("hex");
    return { fingerprint, vectors: data.map((v) => v.embedding) };
  };
}
