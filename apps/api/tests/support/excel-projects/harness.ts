import { once } from "node:events";

import { serve } from "@hono/node-server";
import { schema } from "@tenson/db";
import {
  DATA_SCOPES,
  type PermissionCode,
  PERMISSION_TYPES,
  PERMISSIONS,
  type ImportConflictPolicy,
  XLSX_MIME_TYPE,
} from "@tenson/shared";
import { inArray } from "drizzle-orm";
import ExcelJS from "exceljs";

import { createBackgroundRuntime } from "../../../src/lib/runtime/background-runtime";
import { createBackingStores } from "../../../src/lib/runtime/bootstrap";
import { createExcelModules, productionExcelModules } from "../../../src/lib/runtime/excel-modules";
import { createImportRoutes } from "../../../src/modules/imports/route";
import {
  createS3ObjectStorageClient,
  type ObjectStorageConfig,
} from "../../../src/modules/storage";
import {
  type ApiTestHarness,
  type ApiTestHarnessOptions,
  createApiTestHarness,
  type TestSession,
} from "../harness";
import { projectExport } from "./export";
import { createProjectImportDefinition } from "./import";
import { createProjectTable, permissionCodes, projectBizType, projectPermissions } from "./model";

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

type Mode = "import" | "export" | "both";

export function projectExcel(mode: Mode, includeTestFields = false) {
  return createExcelModules([
    ...productionExcelModules,
    {
      import:
        mode === "export"
          ? undefined
          : createImportRoutes(createProjectImportDefinition(includeTestFields)),
      export: mode === "import" ? undefined : projectExport,
    },
  ]);
}

export async function createProjectHarness({
  mode = "import",
  includeTestFields = false,
  ...options
}: Omit<ApiTestHarnessOptions, "excel" | "permissionCodes"> & {
  mode?: Mode;
  includeTestFields?: boolean;
} = {}) {
  const host = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    permissionCodes,
    excel: projectExcel(mode, includeTestFields),
    ...options,
  });
  // Match the production Node adapter. Its Request wrapper allows bodyLimit to replay a chunked body.
  const globals = { Request, Response };
  const server = serve({
    fetch: host.app.fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  async function dispose() {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    Object.assign(globalThis, globals);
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
    await host.db
      .insert(schema.sysExportBizTypes)
      .values({ code: projectBizType })
      .onConflictDoNothing();
    const editor = await createOperator(host, "project_editor", [
      ...Object.values(projectPermissions),
      PERMISSIONS.SYSTEM_USER_IMPORT,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_DELETE,
    ]);
    const importer = await createOperator(host, "project_importer", [projectPermissions.import]);
    const reader = await createOperator(host, "project_reader", [PERMISSIONS.SYSTEM_FILE_DOWNLOAD]);
    return {
      ...host,
      editor,
      importer,
      reader,
      deptId: host.seeded!.rootDepartment.id,
      request: ({ session }: { session: TestSession }, path: string, init: RequestInit = {}) => {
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

export async function submitProjectImport(
  host: Awaited<ReturnType<typeof createProjectHarness>>,
  rows: (string | number | boolean)[][],
  policy?: ImportConflictPolicy,
  user = host.editor,
) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Projects").addRows(rows);
  const body = new FormData();
  body.append(
    "file",
    new Blob([await workbook.xlsx.writeBuffer()], { type: XLSX_MIME_TYPE }),
    "projects.xlsx",
  );
  if (policy) body.append("conflictPolicy", policy);
  return host.request(user, "/api/projects/import", { method: "POST", body });
}

export async function startProjectWorker(
  host: ApiTestHarness,
  mode: Mode,
  config: ObjectStorageConfig,
) {
  const stores = createBackingStores({ databaseUrl: host.databaseUrl, redisUrl: host.redisUri });
  const runtime = createBackgroundRuntime({
    db: stores.db,
    redis: stores.redis,
    fieldCryptoKeyRing: host.fieldCryptoKeyRing,
    objectStorage: createS3ObjectStorageClient(config),
    excel: projectExcel(mode),
    permissionCodes,
  });
  const close = async () => {
    await runtime.close();
    await stores.close();
  };
  try {
    await runtime.exportsModule.startWorker().waitUntilReady();
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
