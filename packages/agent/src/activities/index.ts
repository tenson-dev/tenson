import { trace } from "@opentelemetry/api";
import {
  chat,
  parsePartialJSON,
  summarize as generateSummary,
  type AnySummarizeAdapter,
  type AnyTextAdapter,
  type TokenUsage,
} from "@tanstack/ai";
import { otelMiddleware } from "@tanstack/ai/middlewares/otel";
import type { QuotaDecision, Usage } from "@workspace/metering";
import { z } from "zod";

import { tokenUsage, type AgentMeter } from "../usage";

interface Activity {
  meter: AgentMeter;
  owner: Pick<Usage, "userId" | "deptId" | "apiKeyId" | "traceId" | "agentId" | "appId">;
  threadId: string;
  text: string;
}

export class ActivityQuotaError extends Error {
  constructor(readonly decision: QuotaDecision) {
    super("Activity quota exceeded");
  }
}

async function middleware({ meter, owner }: Activity, activity: "extract" | "summarize") {
  const dimensions = { ...owner, metadata: { activity } };
  const request: Usage = { ...dimensions, metricCode: "ai.requests", quantity: 1n };
  const decision = await meter.admit(request);
  if (decision.status !== 200) throw new ActivityQuotaError(decision);
  await meter.record(request);
  return [
    otelMiddleware({ tracer: trace.getTracer("@workspace/agent/activities") }),
    {
      name: "activity-metering",
      onUsage: (_ctx: unknown, usage: TokenUsage) => meter.record(tokenUsage(request, usage)),
    },
  ];
}

interface Extraction<S extends z.ZodObject> extends Activity {
  adapter: AnyTextAdapter;
  outputSchema: S;
  abortController?: AbortController;
}

export type ExtractionPart<S extends z.ZodObject> =
  | { type: "partial"; partial: Partial<z.output<S>> }
  | { type: "final"; final: z.output<S> };

async function extractionOptions<S extends z.ZodObject>(options: Extraction<S>) {
  const { adapter, outputSchema, text, threadId, abortController } = options;
  return {
    adapter,
    threadId,
    outputSchema,
    abortController,
    messages: [{ role: "user" as const, content: text }],
    middleware: await middleware(options, "extract"),
  };
}

async function* streamExtraction<S extends z.ZodObject>(
  options: Extraction<S>,
): AsyncGenerator<ExtractionPart<S>> {
  const stream = chat({ ...(await extractionOptions(options)), stream: true });
  // Validate present fields without running whole-object refinements on a prefix.
  const preview = z.object(options.outputSchema.shape).partial();
  let raw = "";
  let result: unknown;
  for await (const chunk of stream) {
    if (chunk.type === "RUN_ERROR") throw new Error(chunk.message);
    if (chunk.type === "TEXT_MESSAGE_CONTENT") {
      raw += chunk.delta;
      const partial = preview.safeParse(parsePartialJSON(raw));
      if (partial.success) yield { type: "partial", partial: partial.data as Partial<z.output<S>> };
    }
    if (chunk.type === "CUSTOM" && chunk.name === "structured-output.complete")
      result = chunk.value.object;
  }
  // Drain terminal usage before a consumer can stop iterating at the final part.
  yield { type: "final", final: options.outputSchema.parse(result) };
}

export function extract<S extends z.ZodObject>(
  options: Extraction<S> & { stream: true },
): AsyncIterable<ExtractionPart<S>>;
export function extract<S extends z.ZodObject>(
  options: Extraction<S> & { stream?: false },
): Promise<z.output<S>>;
export function extract<S extends z.ZodObject>(
  options: Extraction<S> & { stream?: boolean },
): AsyncIterable<ExtractionPart<S>> | Promise<unknown> {
  return options.stream
    ? streamExtraction(options)
    : extractionOptions(options).then((config) => chat({ ...config, stream: false }));
}

export async function summarize(
  options: Activity &
    Pick<
      Parameters<typeof generateSummary>[0],
      "abortSignal" | "timeout" | "focus" | "style" | "maxLength"
    > & { adapter: AnySummarizeAdapter },
) {
  const { adapter, text, threadId, abortSignal, timeout, focus, style, maxLength } = options;
  return generateSummary({
    adapter,
    text,
    threadId,
    abortSignal,
    timeout,
    focus,
    style,
    maxLength,
    stream: false,
    middleware: await middleware(options, "summarize"),
  });
}
