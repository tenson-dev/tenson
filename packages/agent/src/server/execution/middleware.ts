import type { ChatMiddleware, ChatMiddlewareContext, ModelMessage } from "@tanstack/ai";
import { withPersistence, type ChatPersistence } from "@tanstack/ai-persistence";
import {
  ALREADY_LOADED,
  createResourceTool,
  withSkills,
  type LoadSkillResult,
} from "@tanstack/ai-skills";
import { withLocks, type LockStore } from "@tanstack/ai/locks";
import { contentGuardMiddleware } from "@tanstack/ai/middlewares";
import type { Usage } from "@tenson/metering";
import { maskPhone, REDACTED_VALUE, redactSensitiveText } from "@tenson/shared";

import { tokenUsage, type AgentMeter } from "../../usage";
import type { RuntimeEvaluation } from "../evaluators/runtime";
import { formMiddleware, type FormAnswer } from "../interrupts/forms";
import type { AgentMemory, ScheduleMemorySave } from "../memory";
import type { RunAdapter } from "../models/model-fallback";
import type { AgentAuthContext, AgentProfile, ToolRegistry } from "../tools/registry";
import type { RuntimeSkillSource } from "../tools/skills";
import { optimize, type CompactionOptions } from "./compaction";

export type { AgentMeter };

export async function meteringMiddleware(
  meter: AgentMeter | undefined,
  auth: AgentAuthContext,
  agentId: string,
  traceId?: string,
  metadata?: Record<string, unknown>,
  adapter?: RunAdapter,
) {
  const { userId, deptId, apiKeyId } = auth;
  const dimensions = { userId, deptId, agentId, apiKeyId, traceId };
  const request: Usage = {
    ...dimensions,
    metricCode: "ai.requests",
    quantity: 1n,
    ...(metadata ? { metadata } : {}),
  };
  // Admission must run before the first SSE byte, while HTTP can still return 402/429.
  const decision = await meter?.admit(request);
  if (decision && decision.status !== 200) return { decision };
  const recordTokens: NonNullable<ChatMiddleware["onUsage"]> = (ctx, usage) => {
    ctx.defer(
      Promise.resolve(meter?.record(tokenUsage(request, usage, adapter?.currentModel?.().pricing))),
    );
  };
  let recorded = false;
  // Authorization or media preparation can fail after SSE has opened.
  // Structured output can skip the agent loop entirely.
  const recordRequest = (ctx: ChatMiddlewareContext) => {
    if (recorded) return;
    recorded = true;
    ctx.defer(Promise.resolve(meter?.record(request)));
  };
  const middleware: ChatMiddleware = {
    name: "metering",
    onBeforeModelCall: recordRequest,
    onStructuredOutputConfig: recordRequest,
    // onUsage runs before the SDK folds child usage into the parent's RUN_FINISHED.
    onUsage: recordTokens,
    onSubagentUsage: (ctx, { usage }) => recordTokens(ctx, usage),
  };
  return { middleware };
}

export function redactChatText(text: string) {
  return redactSensitiveText(text)
    .replace(/(?:sk-|tak_)[\w-]+/gi, REDACTED_VALUE)
    .replace(/(?<![A-Za-z0-9])\+?\d(?:[ ().-]?\d){6,14}(?![A-Za-z0-9])/g, (phone) =>
      /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(phone) ? phone : (maskPhone(phone) ?? REDACTED_VALUE),
    );
}

function redactMessage(source: ModelMessage): ModelMessage {
  // Private reasoning is neither conversation content nor a client-visible Part.
  const message = source.thinking
    ? { ...source, thinking: undefined, blockOrder: undefined }
    : source;
  if (typeof message.content === "string")
    return { ...message, content: redactChatText(message.content) };
  if (Array.isArray(message.content))
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "text" ? { ...part, content: redactChatText(part.content) } : part,
      ),
    };
  return message;
}

interface MiddlewareOptions {
  locks: LockStore;
  meter: ChatMiddleware;
  delegation?: ChatMiddleware;
  registry: ToolRegistry;
  auth: AgentAuthContext;
  persistence: ChatPersistence;
  approval: ChatMiddleware;
  profile: AgentProfile;
  memory?: AgentMemory;
  evidence: ChatMiddleware;
  attachments?: ChatMiddleware;
  compaction: CompactionOptions;
  maxVisibleSkills?: number;
  setFallbackProjection: (project: () => Promise<ModelMessage[]>) => void;
  evaluation: RuntimeEvaluation;
  inference: ChatMiddleware;
  source: RuntimeSkillSource;
  resume?: { deferredAnswers: FormAnswer[] };
  skipMemorySave?: boolean;
  scheduleMemorySave?: ScheduleMemorySave;
}

export function skillMiddleware(
  source: RuntimeSkillSource,
  { available: names, loaded }: RuntimeEvaluation["skills"],
  violations?: RuntimeEvaluation["violations"],
  maxVisibleSkills = 10,
): ChatMiddleware[] {
  // The SDK validates executable as literal false. Attach our inventory after
  // load_skill validation so the model and the stream share the same result.
  const { listScripts, ...documents } = source;
  const skills = withSkills(
    {
      ...documents,
      async list() {
        const available = await source.list();
        for (const entry of available) names.add(entry.name);
        return available;
      },
      async load(name) {
        try {
          const content = await source.load(name);
          loaded.add(name);
          return content;
        } catch (error) {
          violations?.add("skill");
          throw error;
        }
      },
    },
    {
      instructionTemplate:
        "Call load_skill with a matching skill name before following its instructions.\n\n{skills}\n\nUse read_resource with skill and path to read a listed resource of an activated skill.",
      onLimitExceeded(entries) {
        for (const entry of entries.slice(maxVisibleSkills)) names.delete(entry.name);
        return entries.slice(0, maxVisibleSkills);
      },
    },
  );
  // withSkills only installs load_skill. Register the SDK reader under the same name used in the prompt and guard.
  const reader = { ...createResourceTool(documents), name: "read_resource" };
  return [
    skills,
    {
      name: "skill-resources",
      async onAfterToolCall(_, info) {
        if (info.toolName !== "load_skill" || !info.ok) return;
        const result = info.result as LoadSkillResult;
        if (!loaded.has(result.skill) || result.content === ALREADY_LOADED) return;
        return {
          type: "replaceResult",
          result: { ...result, scripts: await listScripts(result.skill) },
        };
      },
      onConfig(_, config) {
        if (loaded.size && !config.tools.some((tool) => tool.name === reader.name))
          return { tools: [...config.tools, reader] };
      },
    },
  ];
}

export function composeMiddleware({
  locks,
  meter,
  delegation,
  registry,
  auth,
  persistence,
  approval,
  profile,
  memory,
  evidence,
  attachments,
  compaction,
  maxVisibleSkills,
  setFallbackProjection,
  evaluation,
  inference,
  source,
  resume,
  skipMemorySave,
  scheduleMemorySave,
}: MiddlewareOptions) {
  const { messages } = persistence.stores;
  // Restore the transcript before memory looks up the last User message on resume.
  // Keep persistence's stream hooks after the content guards.
  const { onConfig: restoreHistory, ...persistHistory } = withPersistence({
    stores: {
      ...persistence.stores,
      messages: {
        ...messages,
        saveThread: (id, rows) => messages.saveThread(id, rows.map(redactMessage)),
      },
    },
  });
  const { available: names, loaded } = evaluation.skills;
  const [optimizer] = optimize(profile, compaction);
  const { onConfig: appendAnswers, ...forms } = formMiddleware(
    profile.forms ?? [],
    resume?.deferredAnswers,
  );
  const projection: ChatMiddleware = {
    ...optimizer!,
    async onConfig(ctx, config) {
      // Fallback happens inside chatStream, after the SDK ran onConfig. Start from
      // the same canonical messages and recalculate both budgets for the new model.
      const project = async () => {
        const view = await optimizer!.onConfig!(ctx, config);
        // A form answer is a synthetic user message. Appending it before compaction
        // would detach the active turn from its tool calls on resume.
        const answers = await appendAnswers?.(ctx, { ...config, ...view });
        const media = await attachments?.onConfig?.(ctx, { ...config, ...view, ...answers });
        return { ...view, ...answers, ...media };
      };
      if (ctx.phase === "beforeModel")
        setFallbackProjection(async () => (await project()).providerMessages ?? config.messages);
      return project();
    },
  };
  return [
    withLocks(locks),
    meter,
    ...skillMiddleware(source, evaluation.skills, evaluation.violations, maxVisibleSkills),
    { name: "restore-history", onConfig: restoreHistory },
    ...(memory
      ? [
          memory.middleware(auth, {
            skipSave: !!resume || !!skipMemorySave,
            scheduleSave: scheduleMemorySave,
          }),
        ]
      : []),
    ...(delegation ? [delegation] : []),
    evidence,
    registry.guard(auth, names, evaluation.violations, loaded),
    approval,
    forms,
    {
      name: "private-provider-data",
      onChunk: (_, chunk) => {
        if (chunk.type.startsWith("REASONING_")) return null;
        if (chunk.type === "CUSTOM" && chunk.name === "compaction:state") return null;
        // Provider errors can quote the request, credentials or internal endpoints.
        if (chunk.type === "RUN_ERROR")
          return { type: chunk.type, message: "Generation failed", timestamp: chunk.timestamp };
      },
    } satisfies ChatMiddleware,
    contentGuardMiddleware({
      strategy: "buffered",
      bufferSize: 64,
      rules: [
        {
          fn(text) {
            const safe = redactChatText(text);
            if (text !== safe) evaluation.violations.add("redaction");
            return safe;
          },
        },
      ],
    }),
    projection,
    persistHistory,
    inference,
    evaluation.middleware,
  ];
}
