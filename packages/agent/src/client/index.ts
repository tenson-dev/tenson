import { type AnyClientTool, fetchServerSentEvents } from "@tanstack/ai-client";
import { type agentFeedbackSchema, type ChatRejection, chatRejectionSchema } from "@tenson/shared";
import type { z } from "zod";

import { transcription } from "../transcription-activity";

export async function submitFeedback({
  baseUrl = "",
  agentId,
  feedback,
  signal,
}: {
  baseUrl?: string;
  agentId: string;
  feedback: z.input<typeof agentFeedbackSchema>;
  signal?: AbortSignal;
}) {
  const response = await fetch(`${baseUrl}/api/agents/${encodeURIComponent(agentId)}/feedback`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(feedback),
    signal,
  });
  if (!response.ok) throw new Error(`Feedback failed (${response.status})`);
}

export type { MessagePart, UIMessage } from "@tanstack/ai-client";
export { parsePartialJSON, toolDefinition } from "@tanstack/ai/client";
export { approvalSchema, defineFormInterrupt } from "../interrupts";

export type AttachmentReceipt =
  | { accepted: true; reconstruct: boolean }
  | { accepted: false; status?: number; retryAfter?: string; details?: ChatRejection };

export type RetryReceipt = AttachmentReceipt;

export function createAgentClient<const Tools extends readonly AnyClientTool[] = readonly []>({
  baseUrl = "",
  agentId,
  clientTools,
}: {
  baseUrl?: string;
  agentId: string;
  clientTools?: Tools;
}) {
  const url = `${baseUrl}/api/agents/${encodeURIComponent(agentId)}/chat`;
  const transport = {
    credentials: "include",
    headers: { "X-Agent-Delivery": "durable" },
    cancelUrl: `${url}?cancel=1`,
  } as const;
  const connection = fetchServerSentEvents(url, transport);
  const pending = new Map<string, (receipt: AttachmentReceipt) => void>();
  const pendingSubmissions = new Map<string, (receipt: RetryReceipt) => void>();

  async function submitMessage(
    messageId: string,
    send: () => Promise<void>,
  ): Promise<RetryReceipt> {
    const receipt = Promise.withResolvers<RetryReceipt>();
    let rejected: Extract<RetryReceipt, { accepted: false }> | undefined;
    function report(result: RetryReceipt) {
      if (pendingSubmissions.get(messageId) !== report) return;
      pendingSubmissions.delete(messageId);
      if (result.accepted) receipt.resolve(result);
      else rejected = result;
    }
    pendingSubmissions.set(messageId, report);
    function settle() {
      if (pendingSubmissions.get(messageId) === report) {
        pendingSubmissions.delete(messageId);
      }
      receipt.resolve(rejected ?? { accepted: false });
    }
    void send().then(settle, settle);
    return receipt.promise;
  }

  function submitRetry(messageId: string, send: () => Promise<void>): Promise<RetryReceipt> {
    return submitMessage(messageId, send);
  }

  // sendMessage resolves when the stream closes. The draft belongs to the
  // server as soon as its POST succeeds, which may be minutes earlier.
  async function submitAttachments(
    threadId: string,
    messageId: string,
    send: () => Promise<void>,
  ): Promise<AttachmentReceipt> {
    const receipt = Promise.withResolvers<AttachmentReceipt>();
    let rejected: Extract<AttachmentReceipt, { accepted: false }> | undefined;
    function report(result: AttachmentReceipt) {
      if (pending.get(messageId) !== report) return;
      if (result.accepted) {
        pending.delete(messageId);
        receipt.resolve(result);
      } else rejected = result;
    }
    pending.set(messageId, report);
    async function settle() {
      // A previous stream can finish after its 409 receipt has already settled.
      if (pending.get(messageId) !== report) return;
      pending.delete(messageId);
      if (!rejected || (rejected.status && rejected.status >= 500)) {
        // A missing response is ambiguous. Query the authoritative transcript
        // before offering to resend the same id or rejoining the original run.
        const history = await connection.hydrate!(threadId).catch(() => undefined);
        if (
          history?.messages.some((message) => message.id === messageId && message.role === "user")
        ) {
          receipt.resolve({ accepted: true, reconstruct: true });
          return;
        }
      }
      receipt.resolve(rejected ?? { accepted: false });
    }
    void send().then(settle, settle);
    return receipt.promise;
  }

  connection.connect = (messages, data, signal, run) => {
    const resume = !!run.resume?.length;
    const message = resume ? undefined : messages.at(-1);
    const content =
      message && "parts" in message
        ? message.parts
            .filter((part) => part.type === "text")
            .map((part) => part.content)
            .join("")
        : message?.content;
    const latest =
      message?.role === "user" && typeof content === "string"
        ? [{ role: "user" as const, id: message.id, content }]
        : [];
    const report =
      message?.id && data?.attachmentIds
        ? pending.get(message.id)
        : message?.id
          ? pendingSubmissions.get(message.id)
          : undefined;
    const adapter = fetchServerSentEvents(url, {
      ...transport,
      async fetchClient(path, init) {
        const offset = new Headers(init?.headers).get("Last-Event-ID");
        if (offset !== null) {
          // A reconnect carries a cursor only, never a second copy of the POST.
          const query = new URLSearchParams({ runId: run.runId, offset });
          return fetch(`${url}?${query}`, { credentials: "include", signal: init?.signal });
        }
        const response = await fetch(path, init);
        if (report) {
          if (response.ok) report({ accepted: true, reconstruct: false });
          else {
            const text = await response.text().catch(() => "");
            let parsedBody: unknown = null;
            try {
              parsedBody = text ? JSON.parse(text) : null;
            } catch {
              parsedBody = null;
            }
            const details = chatRejectionSchema.safeParse(parsedBody).data;
            if (
              details &&
              "reasonCode" in details &&
              details.reasonCode === "MESSAGE_ALREADY_COMMITTED" &&
              details.messageId === message?.id
            )
              report({ accepted: true, reconstruct: true });
            else
              report({
                accepted: false,
                status: response.status,
                retryAfter: response.headers.get("Retry-After") ?? undefined,
                details,
              });
            return new Response(text, {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers,
            });
          }
        }
        return response;
      },
    });
    return adapter.connect(
      latest,
      resume ? undefined : data,
      signal,
      resume
        ? { ...run, headers: { ...run.headers, "Idempotency-Key": crypto.randomUUID() } }
        : run,
    );
  };
  return {
    connection,
    activities: [transcription] as const,
    submitAttachments,
    submitMessage,
    submitRetry,
    persistence: true as const,
    tools: clientTools,
    submitFeedback: (feedback: z.input<typeof agentFeedbackSchema>, signal?: AbortSignal) =>
      submitFeedback({ baseUrl, agentId, feedback, signal }),
  };
}
