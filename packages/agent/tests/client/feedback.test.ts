import { afterEach, expect, it, vi } from "vitest";

import { createAgentClient, submitFeedback } from "../../src/client";

afterEach(() => vi.unstubAllGlobals());

it("submits feedback with the configured agent and credentials and reports rejection", async () => {
  const requests: Request[] = [];
  const send: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(null, { status: requests.length === 1 ? 202 : 404 });
  };
  vi.stubGlobal("fetch", send);
  const options = { baseUrl: "https://example.test", agentId: "assistant" };
  const feedback = { threadId: "thread", runId: "run", rating: "up" as const };
  await createAgentClient(options).submitFeedback(feedback);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    method: "POST",
    credentials: "include",
    url: "https://example.test/api/agents/assistant/feedback",
  });
  expect(await requests[0]!.json()).toEqual(feedback);
  await expect(submitFeedback({ ...options, feedback })).rejects.toThrow(/404/);
});
