import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { describe, expect, it } from "vitest";

import { QUEUE_BOARD_PATH, QueueBoardLink } from "@/components/monitor/queue-board-link";
import { loadAdminMessages } from "@/i18n/messages";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";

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

async function renderWithAuthz(
  authz: AuthzMe | null,
  locale: "zh-CN" | "en-US" | "ja-JP" = "zh-CN",
) {
  const messages = await loadAdminMessages(locale);
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <IntlProvider locale={locale} messages={messages}>
      <QueryClientProvider client={queryClient}>
        {authz ? (
          <AuthzProvider initialAuthz={authz}>
            <QueueBoardLink />
          </AuthzProvider>
        ) : (
          <QueueBoardLink />
        )}
      </QueryClientProvider>
    </IntlProvider>,
  );
}

describe("Spec 07-04 — Super Admin-only Bull Board entry visibility", () => {
  it("hides queue dashboard link for unauthenticated and non-Super-Admin Users even with full job permissions", async () => {
    expect(await renderWithAuthz(null)).toBe("");
    expect(
      await renderWithAuthz(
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

  it("renders a safe external-tab link to /api/monitor/queues exclusively for Super Admin", async () => {
    const html = await renderWithAuthz(makeAuthz({ isSuperAdmin: true }));
    expect(html).toContain(QUEUE_BOARD_PATH);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("队列看板");
    const superAdmin = makeAuthz({ isSuperAdmin: true });
    expect(await renderWithAuthz(superAdmin, "en-US")).toContain("Queue dashboard");
    expect(await renderWithAuthz(superAdmin, "ja-JP")).toContain("キューダッシュボード");
  });
});
