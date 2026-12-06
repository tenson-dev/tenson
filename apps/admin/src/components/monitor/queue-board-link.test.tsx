import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type AuthzMe, AuthzProvider } from "../../lib/authz";
import { QUEUE_BOARD_PATH, QueueBoardLink } from "./queue-board-link";

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "总公司",
    isSuperAdmin: false,
    roleCodes: [],
    permissions: [],
    dataScopes: [],
    ...overrides,
  };
}

function renderWithAuthz(authz: AuthzMe | null): string {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      {authz ? (
        <AuthzProvider initialAuthz={authz}>
          <QueueBoardLink />
        </AuthzProvider>
      ) : (
        <QueueBoardLink />
      )}
    </QueryClientProvider>,
  );
}

describe("Spec 07-04 — Super Admin-only Bull Board entry visibility", () => {
  it("hides queue dashboard link for unauthenticated and non-Super-Admin Users even with full job permissions", () => {
    expect(renderWithAuthz(null)).toBe("");
    expect(
      renderWithAuthz(
        makeAuthz({
          isSuperAdmin: false,
          permissions: [
            PERMISSIONS.MONITOR_JOB_LIST,
            PERMISSIONS.MONITOR_JOB_CREATE,
            PERMISSIONS.MONITOR_JOB_UPDATE,
            PERMISSIONS.MONITOR_JOB_DELETE,
            PERMISSIONS.MONITOR_JOB_RUN,
            PERMISSIONS.MONITOR_JOB_LOG_LIST,
          ],
        }),
      ),
    ).toBe("");
  });

  it("renders a safe external-tab link to /api/monitor/queues exclusively for Super Admin", () => {
    const html = renderWithAuthz(makeAuthz({ isSuperAdmin: true }));
    expect(html).toContain(QUEUE_BOARD_PATH);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("队列看板");
  });
});
