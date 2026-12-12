import { once } from "node:events";

import { serve } from "@hono/node-server";
import { schema } from "@workspace/db";
import { DATA_SCOPES, type PermissionCode, PERMISSION_TYPES } from "@workspace/shared";
import { inArray } from "drizzle-orm";

import { importRoutes } from "../../../src/app-routes";
import { createImportRoutes } from "../../../src/modules/imports/route";
import {
  type ApiTestHarness,
  type ApiTestHarnessOptions,
  createApiTestHarness,
  type TestSession,
} from "../harness";
import { projectImportDefinition } from "./import";
import { createProjectTable, permissionCodes, projectPermissions } from "./model";

async function createOperator(host: ApiTestHarness, username: string, codes: PermissionCode[]) {
  const password = "Example123!";
  const deptId = host.seeded!.rootDepartment.id;
  const user = await host.createUser({
    username,
    name: username,
    password,
    deptId,
    email: username + "@example.com",
  });
  const [role] = await host.db
    .insert(schema.sysRoles)
    .values({
      code: username,
      name: username,
      dataScope: DATA_SCOPES.DEPT,
    })
    .returning();
  const permissions = await host.db
    .select()
    .from(schema.sysPermissions)
    .where(inArray(schema.sysPermissions.code, codes));
  if (permissions.length > 0) {
    await host.db
      .insert(schema.sysRolePermissions)
      .values(permissions.map(({ id }) => ({ roleId: role!.id, permissionId: id })));
  }
  await host.db.insert(schema.sysUserRoles).values({ roleId: role!.id, userId: user.id });
  return { ...user, roleId: role!.id, session: await host.signIn(username, password) };
}

export async function createProjectHarness(options: ApiTestHarnessOptions = {}) {
  const host = await createApiTestHarness({
    seed: true,
    permissionCodes,
    imports: [...importRoutes, createImportRoutes(projectImportDefinition)],
    ...options,
  });
  const server = serve({
    fetch: host.app.fetch,
    hostname: "127.0.0.1",
    port: 0,
    overrideGlobalObjects: false,
  });
  async function dispose() {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await host.dispose();
  }
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected an HTTP port");
    const url = "http://127.0.0.1:" + address.port;
    await createProjectTable(host.db);
    await host.db.insert(schema.sysPermissions).values(
      Object.values(projectPermissions).map((code) => ({
        code,
        name: code,
        type: PERMISSION_TYPES.ACTION,
      })),
    );
    const editor = await createOperator(host, "project_editor", Object.values(projectPermissions));
    const importer = await createOperator(host, "project_importer", [projectPermissions.import]);
    const reader = await createOperator(host, "project_reader", []);
    return {
      ...host,
      editor,
      importer,
      reader,
      deptId: host.seeded!.rootDepartment.id,
      request({ session }: { session: TestSession }, path: string, init: RequestInit = {}) {
        const headers = new Headers(init.headers);
        headers.set("cookie", session.cookie);
        return fetch(url + path, { ...init, headers });
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
