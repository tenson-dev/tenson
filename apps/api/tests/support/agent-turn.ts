export function agentTurn(threadId: string, runId: string) {
  return {
    threadId,
    runId,
    context: [],
    tools: [],
    state: {},
    forwardedProps: {},
    messages: [{ id: `user-${runId}`, role: "user", content: "Hello" }],
  };
}
