import type { ChatMiddleware, GenericInterruptRequest, InterruptDefinition } from "@tanstack/ai";
import type { z } from "zod";

type Form = InterruptDefinition<string, z.ZodObject, z.ZodObject>;

export interface AgentForm {
  definition: Form;
  toolName: string;
  request: (key: string, result: unknown) => GenericInterruptRequest<Form> | undefined;
  accepts: (payload: unknown, response: unknown) => boolean;
}

export interface FormAnswer {
  form: string;
  key: string;
  response: unknown;
}

// One instance per run: parallel tool results pause together at a single boundary.
export function formMiddleware(
  forms: readonly AgentForm[],
  deferredAnswers: FormAnswer[] = [],
): ChatMiddleware<unknown, Form> {
  const pending: GenericInterruptRequest<Form>[] = [];
  let answers = deferredAnswers;
  return {
    name: "structured-forms",
    onAfterToolCall(_, info) {
      if (!info.ok) return;
      for (const form of forms) {
        if (form.toolName !== info.toolName) continue;
        const request = form.request(info.toolCallId, info.result);
        if (request) pending.push(request);
      }
    },
    onInterruptBoundary(ctx) {
      if (ctx.phase === "afterTools" && pending.length) return { interrupts: pending.splice(0) };
    },
    onInterruptResolution(_, resolutions) {
      answers = resolutions
        .all()
        .flatMap(({ request, status, response }) =>
          status === "resolved"
            ? [{ form: request.definition.id, key: request.key, response }]
            : [],
        );
      return { toolResume: answers.length ? "continue" : "stop" };
    },
    onConfig(ctx, config) {
      if (ctx.phase !== "beforeModel" || !answers.length) return;
      return {
        providerMessages: [
          ...(config.providerMessages ?? config.messages),
          { role: "user", content: JSON.stringify(answers) },
        ],
      };
    },
  };
}
