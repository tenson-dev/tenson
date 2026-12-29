import { addAbortListener } from "node:events";

import { chat, type ChatMiddleware } from "@tanstack/ai";
import type { Database, schema } from "@tenson/db";
import {
  delegationToolPrefix,
  delegationMetadata,
  PERMISSIONS,
  type DelegationTrace,
} from "@tenson/shared";
import { z } from "zod";

import {
  skillMiddleware,
  meteringMiddleware,
  redactChatText,
  type AgentMeter,
} from "../execution/middleware";
import type { createEvidenceRecorder } from "../execution/run-evidence";
import type { DynamicToolsResult } from "../execution/runtime";
import type { RunAdapter } from "../models/model-fallback";
import {
  defineAgentProfile,
  defineAgentTool,
  ToolRegistry,
  type AgentAuthContext,
  type AgentToolEntry,
} from "./registry";
import { type BoundSkill, createSkillSource } from "./skills";

type Definition = Pick<
  typeof schema.agentDefinitions.$inferSelect,
  "id" | "slug" | "name" | "description"
> &
  NonNullable<typeof schema.agentDefinitions.$inferSelect.draft> & {
    publishedVersionId: number;
    versionNumber: number;
  };
type Execution = Pick<
  DelegationTrace,
  "definitionVersionId" | "definitionVersionNumber" | "modelId"
>;
type Reason = NonNullable<DelegationTrace["reason"]>;
type Limits = Pick<Definition, "maxDelegationDepth" | "maxDelegationsPerRun">;
export interface DelegationOptions {
  root: Definition;
  builtinSkills: (target: Definition) => readonly BoundSkill[];
  visible: (slugs: string[], auth: AgentAuthContext) => Promise<Definition[]>;
  model: (target: Definition) => Promise<RunAdapter>;
  tools: (
    target: Definition,
    auth: AgentAuthContext,
    signal: AbortSignal,
  ) => Promise<DynamicToolsResult>;
}

function toolName({ slug, id }: Definition) {
  const name = delegationToolPrefix + slug.replaceAll("-", "_");
  // A slug never starts with "_". Reserve that namespace for long slugs so
  // truncation cannot merge two different Agent Definitions.
  return name.length <= 64 ? name : delegationToolPrefix + "_" + id;
}

function blocked(errorCode: Reason) {
  return { ok: false as const, errorCode, message: "Delegation stopped. Do not retry." };
}

export async function createDelegation(
  options: DelegationOptions,
  db: Database,
  auth: AgentAuthContext,
  meter: AgentMeter | undefined,
  record: (entries: DelegationTrace[]) => Promise<void>,
  evidence: ReturnType<typeof createEvidenceRecorder>,
  onError: (cause: unknown) => void,
) {
  // Siblings share the budget and evidence sequence. They must never appear on each
  // other's call stack or consume each other's branch-specific depth limit.
  let totalDelegations = 0;

  async function build(
    parent: Definition,
    stack: Definition[],
    limits: Limits,
    report: typeof record,
  ) {
    const depth = stack.length;
    const callStack = stack.map((row) => row.slug);
    const declared = parent.delegateAgentSlugs.filter((slug) => !callStack.includes(slug));
    const visible = declared.length ? await options.visible(declared, auth) : [];
    const targets = new Map(visible.map((row) => [toolName(row), row]));
    const executed = new Set<string>();

    const tools: AgentToolEntry[] = visible.map((target) =>
      defineAgentTool({
        name: toolName(target),
        evidence: { kind: "delegation" },
        description: `Delegate a read-only task to ${target.name}. ${target.description}`,
        permission: PERMISSIONS.AGENT_CHAT,
        riskLevel: "read",
        inputSchema: z.strictObject({ task: z.string().trim().min(1).max(32768) }),
        resultMetadataSchema: delegationMetadata,
      }).server(async ({ task }, { context, toolCallId, abortSignal, setResultMetadata }) => {
        executed.add(toolCallId!);
        const start = performance.now();
        const nested: DelegationTrace[] = [];
        const execution: Execution = {};
        const result = await invoke(target, context, task, abortSignal!, nested, execution).catch(
          (cause: unknown) => {
            onError(cause);
            return blocked("DELEGATION_FAILED");
          },
        );
        const hidden = !result.ok && result.errorCode === "DELEGATION_FORBIDDEN";
        const entry: DelegationTrace = {
          ...execution,
          slug: hidden ? null : target.slug,
          name: hidden ? null : target.name,
          parentSlug: parent.slug,
          depth,
          durationMs: Math.round(performance.now() - start),
          status: result.ok
            ? "completed"
            : result.errorCode === "DELEGATION_FAILED"
              ? "failed"
              : "blocked",
          ...(!result.ok && { reason: result.errorCode }),
        };
        const delegations = [entry, ...nested];
        await report(delegations);
        setResultMetadata?.({ delegations });
        return result;
      }),
    );

    async function invoke(
      target: Definition,
      context: AgentAuthContext,
      task: string,
      signal: AbortSignal,
      nested: DelegationTrace[],
      execution: Execution,
    ) {
      // Recheck the entire path after model inference. A disabled ancestor,
      // removed edge or tightened limit takes effect before another model call.
      const rows = await options.visible([...callStack, target.slug], context);
      const path = new Map(rows.map((row) => [row.slug, row]));
      const current = path.get(target.slug);
      if (!current) return blocked("DELEGATION_FORBIDDEN");
      let { maxDelegationDepth, maxDelegationsPerRun } = limits;
      for (const [i, slug] of callStack.entries()) {
        const row = path.get(slug);
        if (!row?.delegateAgentSlugs.includes(callStack[i + 1] ?? target.slug))
          return blocked("DELEGATION_FORBIDDEN");
        maxDelegationDepth = Math.min(maxDelegationDepth, row.maxDelegationDepth);
        maxDelegationsPerRun = Math.min(maxDelegationsPerRun, row.maxDelegationsPerRun);
      }
      if (depth > maxDelegationDepth) return blocked("DELEGATION_DEPTH_EXCEEDED");
      if (totalDelegations >= maxDelegationsPerRun) return blocked("DELEGATION_LIMIT_EXCEEDED");
      totalDelegations++;
      signal.throwIfAborted();
      execution.definitionVersionId = current.publishedVersionId;
      execution.definitionVersionNumber = current.versionNumber;
      const adapter = await options.model(current);
      execution.modelId = adapter.currentModel?.().modelId ?? current.modelId ?? adapter.model;
      const admission = await meteringMiddleware(
        meter,
        context,
        current.slug,
        context.agentRun?.traceId,
        {
          activity: "delegation",
          parentSlug: parent.slug,
          modelId: execution.modelId,
        },
        adapter,
      );
      if (!admission.middleware) return blocked("DELEGATION_QUOTA_EXCEEDED");
      const children = await build(
        current,
        [...stack, current],
        { maxDelegationDepth, maxDelegationsPerRun },
        async (entries) => {
          nested.push(...entries);
        },
      );
      const loaded = await options.tools(current, context, signal);
      try {
        const registry = new ToolRegistry(
          defineAgentProfile({
            id: current.slug,
            tools: [
              ...loaded.tools.filter(
                (entry) =>
                  entry.riskLevel === "read" && !entry.tool.needsApproval && entry.tool.execute,
              ),
              ...children.tools,
            ],
          }),
        );
        const source = createSkillSource(
          db,
          current.slug,
          context.permissions,
          options.builtinSkills(current),
          false,
          current.publishedVersionId,
        );
        const skills = { available: new Set<string>(), loaded: new Set<string>() };
        const controller = new AbortController();
        signal.throwIfAborted();
        using _ = addAbortListener(signal, () => controller.abort(signal.reason));
        // Only the task and the final answer cross this boundary. There is no
        // child transcript, approval resume, memory or separate thread owner.
        const answer = await chat({
          adapter,
          context,
          threadId: context.agentRun!.threadId,
          abortController: controller,
          stream: false,
          systemPrompts: [
            current.systemPrompt,
            "Answer the delegated task in the User's language. Use read-only tools only. Do not retry rejected delegations.",
          ],
          messages: [{ role: "user", content: redactChatText(task) }],
          tools: registry.tools(context),
          lazyToolsConfig: { includeDescription: "first-sentence" },
          middleware: [
            admission.middleware,
            ...skillMiddleware(source, skills),
            children.middleware,
            evidence(
              {
                agentSlug: current.slug,
                definitionVersionNumber: current.versionNumber,
                delegationPath: [...callStack.slice(1), current.slug],
              },
              registry,
            ),
            registry.guard(context, skills.available, undefined, skills.loaded),
          ],
        });
        signal.throwIfAborted();
        if (children.rejection) return blocked(children.rejection);
        return { ok: true as const, answer: redactChatText(answer.text) };
      } finally {
        execution.modelId = adapter.currentModel?.().modelId ?? execution.modelId;
        await loaded.close();
      }
    }

    function rejectionFor(name: string): DelegationTrace & { reason: Reason } {
      const ancestor = stack.find((row) => toolName(row) === name);
      const target = ancestor ?? targets.get(name);
      const reason = ancestor
        ? "DELEGATION_CYCLE_DETECTED"
        : target
          ? "DELEGATION_INVALID_INPUT"
          : "DELEGATION_FORBIDDEN";
      return {
        slug: target?.slug ?? null,
        name: target?.name ?? null,
        parentSlug: parent.slug,
        depth,
        status: "blocked",
        durationMs: 0,
        reason,
      };
    }
    let rejection: Reason | undefined;
    const middleware: ChatMiddleware = {
      name: "delegation-guard",
      // No tools means no SDK tool phase. Observe the attempt before the
      // permission guard suppresses unregistered tool events on the wire.
      async onChunk(ctx, chunk) {
        if (
          !ctx.hasTools &&
          chunk.type === "TOOL_CALL_START" &&
          chunk.toolCallName.startsWith(delegationToolPrefix)
        ) {
          const entry = rejectionFor(chunk.toolCallName);
          rejection = entry.reason;
          await report([entry]);
        }
      },
      async onToolPhaseComplete(_, { results }) {
        // Unknown tools and invalid inputs never reach the SDK execution hook.
        for (const call of results) {
          if (!call.toolName.startsWith(delegationToolPrefix) || executed.delete(call.toolCallId))
            continue;
          const entry = rejectionFor(call.toolName);
          call.result = blocked(entry.reason);
          await report([entry]);
        }
      },
    };
    return {
      tools,
      middleware,
      get rejection() {
        return rejection;
      },
    };
  }
  return build(options.root, [options.root], options.root, record);
}
