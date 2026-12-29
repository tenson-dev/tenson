// @vitest-environment happy-dom
import { PERMISSIONS } from "@tenson/shared";
import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Route as Departments } from "@/routes/_dashboard/system/departments";
import { Route as Notices } from "@/routes/_dashboard/system/notices";

import { agent, performAgentAction } from "../../support/agent-confirmation";
import { renderAgentRoute } from "../../support/agent-route-harness";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));

it("collapses only the named Department branch and exposes its new action in the snapshot", async () => {
  const items = [
    { id: 1, parentId: null, path: "1", name: "HQ" },
    { id: 2, parentId: 1, path: "1.2", name: "Sales" },
    { id: 3, parentId: 1, path: "1.3", name: "Sales" },
    { id: 4, parentId: 2, path: "1.2.4", name: "North" },
    { id: 5, parentId: 3, path: "1.3.5", name: "South" },
  ].map((dept) => ({
    ...dept,
    isRoot: dept.parentId === null,
    sortOrder: dept.id,
    status: "active" as const,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  }));
  await renderAgentRoute(
    Departments,
    "/system/departments",
    [PERMISSIONS.SYSTEM_DEPT_LIST, PERMISSIONS.SYSTEM_DEPT_CREATE, PERMISSIONS.SYSTEM_DEPT_UPDATE],
    { locale: "en-US", departments: items },
  );
  await screen.findByText("South");
  const labels = () =>
    agent
      .snapshot()
      .filter((item) => !item.offPage)
      .map((item) => item.label);
  const initial = labels();
  for (const id of [2, 3]) {
    for (const action of ["Edit", "Collapse", "Actions for"]) {
      const label = `${action} Sales (#${id})`;
      expect(
        initial.filter((name) => name === label),
        label,
      ).toHaveLength(1);
    }
  }
  await performAgentAction({ ref: "Collapse Sales (#3)", action: "press" });
  expect(screen.getByText("North")).toBeTruthy();
  expect(screen.queryByText("South")).toBeNull();
  expect(labels()).toContain("Collapse Sales (#2)");
  expect(labels()).toContain("Expand Sales (#3)");
});

it("distinguishes same-title Notices and opens a draft by its title", async () => {
  const items = [7, 8].map((id) => ({
    id,
    title: "Holiday",
    noticeType: "notice" as const,
    content: { type: "doc" as const },
    status: "published" as const,
    publicationNumber: 1,
    publishedBy: "operator",
    publishedByName: "Chen",
    publishedByArchived: false,
    publishedAt: "2026-12-01T00:00:00Z",
    revokedBy: null,
    revokedByName: null,
    revokedByArchived: false,
    revokedAt: null,
    createdBy: "operator",
    createdByName: "Chen",
    createdByArchived: false,
    readCount: 0,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  }));
  server.use(
    api.get("/api/notices", ({ response }) =>
      response(200).json({
        items: [
          ...items,
          {
            ...items[0]!,
            id: 9,
            status: "draft",
            publicationNumber: 0,
            publishedAt: null,
            publishedBy: null,
            publishedByName: null,
          },
        ],
        page: 1,
        pageSize: 20,
        total: 3,
      }),
    ),
  );
  await renderAgentRoute(Notices, "/system/notices", [PERMISSIONS.SYSTEM_NOTICE_LIST], {
    locale: "en-US",
  });
  await screen.findAllByText("Holiday");
  const labels = agent
    .snapshot()
    .filter((item) => !item.offPage)
    .map((item) => item.label);
  for (const id of [7, 8]) {
    const row = `Holiday (#${id})`;
    expect(screen.getByRole("button", { name: `Preview ${row}` }).textContent).toBe("Holiday");
    for (const label of [
      `Preview ${row}`,
      `View ${row}`,
      `0 readers · ${row}`,
      `Actions for ${row}`,
    ]) {
      expect(
        labels.filter((name) => name === label),
        label,
      ).toHaveLength(1);
    }
  }
  expect(labels).toContain("Preview Holiday (#9)");
  expect(labels).not.toContain("View Holiday (#9)");
  await performAgentAction({ ref: "Preview Holiday (#9)", action: "press" });
  await screen.findByRole("dialog", { name: "Holiday" });
  expect(screen.getByText("Unpublished draft preview")).toBeTruthy();
});
