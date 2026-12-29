import { createAgent, registerTools } from "@ui-sdk/react/agent";

declare global {
  interface Window {
    __tensonAgent?: ReturnType<typeof createAgent>;
  }
}

const agent = createAgent();
// 控制台默认拒绝确认步骤。WebMCP 的 allow 可代人批准，必须单独拒绝。
const unregisterTools = registerTools(agent, { allow: (step) => !step.confirm });
window.__tensonAgent = agent;

export function unregister() {
  unregisterTools();
  delete window.__tensonAgent;
}

if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.dispose(unregister);
}
