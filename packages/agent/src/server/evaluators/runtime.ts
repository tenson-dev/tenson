import type { ChatMiddleware, ChatMiddlewareContext, FinishInfo } from "@tanstack/ai";
import type { AuthzSnapshot } from "@tenson/shared";

import type { AgentRun, AgentScore } from "../observability/score-bridge";
import type { AgentAuthContext } from "../tools/registry";
import type { JudgeInput } from "./llm-judge";
import type { GuardViolation, Rule } from "./rules";

export type Evaluation =
  | {
      kind: "rule";
      run: AgentRun;
      rule: Rule;
      subjectId?: string;
      scope?: { actor: AuthzSnapshot; departments: number[]; users: string[] };
    }
  | {
      kind: "judge";
      run: AgentRun;
      owner: Pick<AgentAuthContext, "userId" | "deptId" | "apiKeyId">;
      input: JudgeInput;
    }
  | { kind: "score"; score: AgentScore; evaluatorModel?: string };

export interface EvaluationSink {
  sampleRate: number;
  enqueue: (event: Evaluation) => Promise<void>;
}

export function runtimeEvalMiddleware(
  run: AgentRun,
  auth: AgentAuthContext,
  sink: EvaluationSink | undefined,
  approvals: { interruptId: string; decision: "approved" | "edited" | "rejected" }[],
  redact: (value: string) => string,
  maxChars = 4096,
) {
  const violations = new Set<GuardViolation>();
  const departments = new Set<number>();
  const users = new Set<string>();
  const tools = new Set<string>();
  const { userId, deptId, apiKeyId } = auth;
  function finish(ctx: ChatMiddlewareContext<{ skipEval?: boolean }>, info?: FinishInfo) {
    if (!sink || ctx.context.skipEval) return;
    const { deptName, deptPath, dataScopes, isSuperAdmin, roleCodes, roleIds, permissions } = auth;
    const scope =
      departments.size || users.size
        ? {
            departments: [...departments],
            users: [...users],
            actor: {
              userId,
              deptId,
              deptName,
              deptPath,
              dataScopes,
              isSuperAdmin,
              roleCodes,
              roleIds,
              permissions,
            },
          }
        : undefined;
    ctx.defer(
      sink.enqueue({
        kind: "rule",
        run,
        rule: { name: "runtime_guard_pass", violations: [...violations] },
        scope,
      }),
    );
    // Failed or aborted resumes can return unexecuted claims to pending.
    if (!info) return;
    for (const { interruptId, decision } of approvals)
      ctx.defer(
        sink.enqueue({
          kind: "rule",
          run,
          subjectId: interruptId,
          rule: { name: "approval_outcome", decision },
        }),
      );
    const { content } = info;
    if (!content.trim() || Math.random() >= sink.sampleRate) return;
    const prompt = ctx.messages.findLast((message) => message.role === "user")?.content;
    if (typeof prompt !== "string") return;
    ctx.defer(
      sink.enqueue({
        kind: "judge",
        run,
        owner: { userId, deptId, apiKeyId },
        input: {
          prompt: redact(prompt).slice(0, maxChars),
          answer: redact(content).slice(0, maxChars),
          tools: [...tools],
        },
      }),
    );
  }
  const middleware: ChatMiddleware<{ skipEval?: boolean }> = {
    name: "runtime-eval",
    onGuardToolCall(_, call) {
      tools.add(call.toolName);
      const args = call.args;
      if (args && typeof args === "object" && "deptId" in args && typeof args.deptId === "number")
        departments.add(args.deptId);
    },
    onFinish: finish,
    onError: (ctx) => finish(ctx),
    onAbort: (ctx) => finish(ctx),
  };
  return {
    middleware,
    violations,
    skills: { available: new Set<string>(), loaded: new Set<string>() },
    observeUser: (id: string) => {
      users.add(id);
    },
    observeDepartment: (id: number) => {
      departments.add(id);
    },
  };
}
export type RuntimeEvaluation = ReturnType<typeof runtimeEvalMiddleware>;
