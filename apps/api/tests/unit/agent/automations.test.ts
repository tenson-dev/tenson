import { createDb, type DbPool } from "@tenson/db";
import { type AuthzSnapshot, ERROR_CODES } from "@tenson/shared";
import { expect, it, vi } from "vitest";

import { agentAutomationOptions } from "../../../src/modules/agent/automations/access";
import { createAutomationService } from "../../../src/modules/agent/automations/service";

const actor: AuthzSnapshot = {
  userId: "user-1",
  deptId: 1,
  deptPath: "1",
  deptName: "HQ",
  isSuperAdmin: false,
  roleIds: [],
  roleCodes: [],
  permissions: [],
  dataScopes: [],
};

it("rejects Agent Automation changes and runs before database access without a queue", async () => {
  const query = vi.fn();
  const db = createDb({ query } as unknown as DbPool);
  const service = createAutomationService({ db } as Parameters<typeof createAutomationService>[0]);
  const unavailable = { status: 503, code: ERROR_CODES.SERVICE_UNAVAILABLE };
  await expect(service.save(actor, { id: 1, input: { name: "Daily" } })).rejects.toMatchObject(
    unavailable,
  );
  await expect(service.remove(actor, 1)).rejects.toMatchObject(unavailable);
  await expect(service.run(actor, 1, false)).rejects.toMatchObject(unavailable);
  expect(query).not.toHaveBeenCalled();
});

it("reports a missing User when loading Agent Automation options", async () => {
  const db = createDb({ query: async () => ({ rows: [] }) } as unknown as DbPool);
  await expect(agentAutomationOptions(db, actor)).rejects.toMatchObject({
    status: 404,
    messageKey: "errors.userNotFound",
  });
});
