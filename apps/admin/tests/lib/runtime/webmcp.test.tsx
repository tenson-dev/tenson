// @vitest-environment happy-dom
import { Button } from "@tenson/ui/components/button";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Tool = { name: string; execute: (input: object) => unknown };
const tools = new Map<string, Tool>();

async function loadDevTools() {
  await import("@/lib/runtime/dev-tools");
  await vi.dynamicImportSettled();
}

beforeEach(() => {
  vi.stubEnv("VITE_ENABLE_WEBMCP", "true");
  Object.assign(document, {
    modelContext: {
      registerTool: async (tool: Tool, { signal }: { signal: AbortSignal }) => {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => tools.delete(tool.name));
      },
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
  delete window.__tensonAgent;
  tools.clear();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("publishes the three WebMCP tools and a console agent on client startup", async () => {
  await loadDevTools();

  expect([...tools.keys()].sort()).toEqual(["act", "query", "snapshot"]);
  expect(window.__tensonAgent?.snapshot()).toEqual([]);
});

it("unregisters all browser tools and removes the console agent on disposal", async () => {
  const { unregister } = await import("@/lib/runtime/webmcp");
  expect(tools.size).toBe(3);

  unregister();

  expect(tools.size).toBe(0);
  expect(window).not.toHaveProperty("__tensonAgent");
});

it.each([undefined, "false", "1"])(
  "keeps WebMCP off when VITE_ENABLE_WEBMCP is %s",
  async (flag) => {
    vi.stubEnv("VITE_ENABLE_WEBMCP", flag);

    await loadDevTools();

    expect(tools.size).toBe(0);
    expect(window).not.toHaveProperty("__tensonAgent");
  },
);

it.each([
  ["SSR", true],
  ["DEV", false],
] as const)("keeps WebMCP off when %s is %s despite explicit opt-in", async (key, value) => {
  vi.stubEnv(key, value);

  await loadDevTools();

  expect(tools.size).toBe(0);
  expect(window).not.toHaveProperty("__tensonAgent");
});

it("lets WebMCP activate an ordinary control", async () => {
  const search = vi.fn();
  render(<Button onClick={search}>搜索</Button>);
  await loadDevTools();

  await act(async () => {
    const result = await tools.get("act")!.execute({ steps: [{ ref: "搜索", action: "press" }] });
    expect(result).toMatchObject({ ok: true });
  });
  expect(search).toHaveBeenCalledOnce();
});

it("leaves marked actions to a person through WebMCP and the console", async () => {
  const remove = vi.fn();
  render(
    <Button data-agent-confirm="删除后无法恢复" onClick={remove}>
      确认删除
    </Button>,
  );
  await loadDevTools();

  expect(window.__tensonAgent?.snapshot()).toContainEqual(
    expect.objectContaining({ label: "确认删除", confirm: "删除后无法恢复", actions: ["press"] }),
  );
  const input = { steps: [{ ref: "确认删除", action: "press" }] };
  await act(async () => {
    expect(await tools.get("act")!.execute(input)).toMatchObject({ ok: false });
    expect(await window.__tensonAgent!.act(input)).toMatchObject({ ok: false });
  });
  expect(remove).not.toHaveBeenCalled();
});
