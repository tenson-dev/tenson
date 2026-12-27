import { fetchEventSource } from "@microsoft/fetch-event-source";
import type { ApiComponents } from "@tenson/api-client";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { ApiHttpError, formatApiErrorMessage } from "../../../lib/api/api-error";
import { apiFetchClient } from "../../../lib/api/client";

type Body = ApiComponents["schemas"]["AgentModelStreamDebugBody"];
type DebugEvent = ApiComponents["schemas"]["AgentModelStreamDebugEvent"];
export type Summary = Extract<DebugEvent, { type: "done" }>;
interface Turn {
  id: string;
  prompt: string;
  text: string;
  reasoning: string;
  summary?: Summary;
  error?: string;
  stopped?: boolean;
}
const path = "/api/agents/models/{id}/debug/stream";

export function useModelDebug() {
  const t = useTranslations("agent.models.debug");
  const [turns, setTurns] = useState<Turn[]>([]);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const last = turns.at(-1);
  const pending = !!last && !last.summary && !last.error && !last.stopped;

  function stop() {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setTurns((rows) =>
      rows.map((row, index) => (index === rows.length - 1 ? { ...row, stopped: true } : row)),
    );
  }
  function clear() {
    active.current?.abort();
    active.current = null;
    setTurns([]);
  }
  async function send(id: string, prompt: string, options: Omit<Body, "messages">) {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    // Only completed answers are conversation context. Never replay reasoning or interrupted fragments.
    const messages: Body["messages"] = [];
    for (const turn of turns) {
      if (turn.summary && turn.text.trim())
        messages.push(
          { role: "user", content: turn.prompt },
          { role: "assistant", content: turn.text },
        );
    }
    messages.push({ role: "user", content: prompt });
    let turn: Turn = { id: crypto.randomUUID(), prompt, text: "", reasoning: "" };
    const update = (patch: Partial<Turn>) => {
      if (signal.aborted) return;
      turn = { ...turn, ...patch };
      setTurns([...turns, turn]);
    };
    update({});
    try {
      // A reconnect would repeat a billable POST. The generated client owns credentials and locale.
      await fetchEventSource(path, {
        signal,
        openWhenHidden: true,
        fetch: async (_, init) => {
          const { response, error } = await apiFetchClient.POST(path, {
            params: { path: { id } },
            body: { ...options, messages },
            parseAs: "stream",
            signal: init?.signal,
          });
          if (!response.ok) throw ApiHttpError.fromPayload(response, error);
          return response;
        },
        onmessage({ data }) {
          const event = JSON.parse(data) as DebugEvent;
          switch (event.type) {
            case "text":
            case "reasoning":
              update({ [event.type]: turn[event.type] + event.delta });
              break;
            case "done":
              update({ summary: event });
              break;
            case "error":
              update({ error: t("failure") });
              break;
          }
        },
        onerror(error) {
          throw error;
        },
      });
      if (!turn.summary && !turn.error) update({ error: t("failure") });
    } catch (error) {
      update({
        error:
          error instanceof ApiHttpError ? formatApiErrorMessage(error, t("failure")) : t("failure"),
      });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  return { turns, pending, send, clear, stop };
}
