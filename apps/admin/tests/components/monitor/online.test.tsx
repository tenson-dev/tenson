// @vitest-environment happy-dom
import { PERMISSIONS } from "@tenson/shared";
import { screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Route } from "@/routes/_dashboard/monitor/online";

import { agent, confirmAgentAction, performAgentAction } from "../../support/agent-confirmation";
import { renderAgentRoute } from "../../support/agent-route-harness";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));

it("revokes only the selected Session from the refreshed list without exposing its ID", async () => {
  const revoked: string[] = [];
  let sessions = [1, 2].map((id) => ({
    sessionId: `private-session-${id}`,
    userId: "user-a",
    username: "alice",
    name: "Alice",
    email: "alice@example.test",
    deptId: 1,
    deptName: "HQ",
    ipAddress: `192.0.2.${id}`,
    userAgent: null,
    impersonatedBy: null,
    impersonatedByUsername: null,
    impersonatedByName: null,
    isSuperAdmin: false,
    isCurrentSession: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    expiresAt: "2026-01-02T00:00:00Z",
  }));
  server.use(
    api.get("/api/monitor/online", ({ response }) =>
      response(200).json({ items: sessions, total: sessions.length, page: 1, pageSize: 20 }),
    ),
    api.delete("/api/monitor/online/sessions/{sessionId}", ({ params, response }) => {
      revoked.push(params.sessionId);
      sessions = sessions.filter((item) => item.sessionId !== params.sessionId);
      return response(200).json({ revoked: true, sessionId: params.sessionId, userId: "user-a" });
    }),
  );
  await renderAgentRoute(
    Route,
    "/monitor/online",
    [PERMISSIONS.MONITOR_ONLINE_LIST, PERMISSIONS.MONITOR_ONLINE_REVOKE],
    { locale: "en-US" },
  );
  await screen.findByRole("button", { name: "Revoke session alice (#2)" });
  expect(JSON.stringify(agent.snapshot())).not.toContain("private-session-");
  sessions.reverse();
  await performAgentAction({ ref: "Refresh", action: "press" });
  await waitFor(() => expect(screen.getAllByRole("row")[1]?.textContent).toContain("192.0.2.2"));
  const actions = agent
    .snapshot()
    .filter((entry) => !entry.offPage && entry.label?.startsWith("Revoke session alice"));
  expect(actions.map((item) => item.label)).toEqual([
    "Revoke session alice (#1)",
    "Revoke session alice (#2)",
  ]);
  await performAgentAction({ ref: actions[0]!.ref, action: "press" });
  await screen.findByRole("alertdialog");
  await confirmAgentAction("Confirm revocation", "192.0.2.2", () => expect(revoked).toEqual([]));
  await waitFor(() => expect(screen.queryByText("192.0.2.2")).toBeNull());
  expect(revoked).toEqual(["private-session-2"]);
  expect(screen.getByText("192.0.2.1")).toBeTruthy();
  expect(JSON.stringify(agent.snapshot())).not.toContain("private-session-");
});
