import { schema } from "@tenson/db";
import { REALTIME_EVENT_TYPES } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { MailMessage } from "../../../src/lib/infra/mail";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_BASE_URL,
  type TestSession,
  waitForCondition,
} from "../../support/harness";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";
import { exportFilteredUsers } from "../../support/user-export";

let h: ApiTestHarness;
let owner: TestSession;
let sent: MailMessage[];
beforeEach(async () => {
  sent = [];
  h = await createApiTestHarness({
    seed: true,
    objectStorage: createInMemoryObjectStorageClient(),
    syncExportMaxRows: 1,
    mail: {
      provider: "smtp",
      degraded: false,
      async sendMail(message) {
        sent.push(message);
        return { provider: "smtp", degraded: false, delivered: true };
      },
    },
  });
  owner = await h.signIn("admin", "Admin123!");
  await h.createUser({
    username: "other_exporter",
    name: "Other",
    email: "other@example.test",
    password: "Fixture123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  await h.notifications.startWorker().waitUntilReady();
});
afterEach(async () => h?.dispose());

it("keeps the completed Export Job in the owner's inbox and sends one email alongside the export refresh signal", async () => {
  const stream = await owner.openSseStream();
  try {
    await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
    const accepted = await exportFilteredUsers(owner);
    expect(accepted.status).toBe(202);
    const { job } = (await accepted.json()) as { job: { id: number; fileName: string } };
    await h.exportsModule.startWorker({ concurrency: 1 }).waitUntilReady();
    const created = await stream.nextRealtimeEvent(
      REALTIME_EVENT_TYPES.NOTIFICATION_CREATED,
      15_000,
    );
    expect(created.payload).toMatchObject({ topicKey: "task.export", silent: false });
    await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.EXPORT_COMPLETED);
    expect(await (await owner.request("/api/notifications?group=task")).json()).toMatchObject({
      total: 1,
      unreadCount: 1,
      items: [
        {
          topicKey: "task.export",
          eventType: "export.completed",
          severity: "info",
          title: expect.stringContaining(job.fileName),
          actionUrl: "/#exports",
        },
      ],
    });
    expect(await h.db.select().from(schema.sysNotifications)).toMatchObject([
      { userId: h.seeded!.superAdminUserId },
    ]);
    await waitForCondition(() => sent.length === 1);
    expect(sent).toMatchObject([
      {
        to: ["admin@example.com"],
        subject: expect.stringContaining(job.fileName),
        text: expect.stringContaining(new URL("/#exports", TEST_BASE_URL).href),
      },
    ]);
    expect((await owner.request(`/api/exports/${job.id}/download`)).status).toBe(302);
  } finally {
    await stream.close();
  }
});

it("retains a failed Export Job for an offline owner and tracks the email without raw failure data", async () => {
  const accepted = await exportFilteredUsers(owner);
  expect(accepted.status).toBe(202);
  const { job } = (await accepted.json()) as { job: { id: number; fileName: string } };
  expect(
    (
      await owner.json("/api/me/preferences", "PATCH", {
        locale: "en-US",
        timezone: "America/New_York",
      })
    ).status,
  ).toBe(200);
  await h.db
    .update(schema.sysDepartments)
    .set({ status: "disabled" })
    .where(eq(schema.sysDepartments.id, h.seeded!.rootDepartment.id));
  await h.exportsModule.startWorker({ concurrency: 1 }).waitUntilReady();
  await waitForCondition(
    async () =>
      (await h.db.$count(schema.sysExportJobs, eq(schema.sysExportJobs.status, "failed"))) === 1,
  );
  await waitForCondition(async () => (await h.db.$count(schema.sysNotifications)) === 1);
  expect(await (await owner.request("/api/notifications?group=task")).json()).toMatchObject({
    total: 1,
    unreadCount: 1,
    items: [
      {
        topicKey: "task.export",
        eventType: "export.failed",
        severity: "error",
        title: expect.stringContaining("Export failed"),
        actionUrl: "/#exports",
      },
    ],
  });
  await waitForCondition(
    async () =>
      (await h.db.$count(
        schema.sysNotificationDeliveries,
        eq(schema.sysNotificationDeliveries.status, "delivered"),
      )) === 2,
  );
  expect(sent).toMatchObject([
    {
      to: ["admin@example.com"],
      subject: expect.stringContaining(job.fileName),
      text: expect.stringContaining("America/New_York"),
    },
  ]);
  expect(sent[0]!.text).not.toContain("部门");
});
