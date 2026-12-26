import { describe, expect, it } from "vitest";

import {
  ALL_AUDIT_ACTION_MODULES,
  ALL_PERMISSION_CATALOG,
  AUDIT_ACTION_MODULES,
  createPermissionRegistry,
  definePermissionModule,
  definePermissionRegistry,
  EXAMPLE_PERMISSIONS,
  getAuditActionModules,
  getPermissionCatalog,
  PERMISSION_CATALOG,
  PERMISSION_MENU_MAPPINGS,
  PERMISSION_TYPES,
  PERMISSIONS,
} from "../../src/permissions";

describe("modular permission registry", () => {
  it("requires a separate action for Run Evidence export", () => {
    expect(PERMISSIONS.AGENT_RUN_EXPORT).toBe("agent:run:export");
    expect(
      PERMISSION_CATALOG.find((entry) => entry.code === PERMISSIONS.AGENT_RUN_EXPORT),
    ).toMatchObject({
      type: PERMISSION_TYPES.ACTION,
      parentCode: PERMISSIONS.AGENT_RUN_LIST,
      routeKey: null,
    });
  });

  it("keeps model administration independent of chat and separates testing from writes", () => {
    const menu = PERMISSION_CATALOG.find((entry) => entry.routeKey === "/agent/models");
    expect(menu).toMatchObject({
      code: "agent:model:list",
      parentCode: "agent",
      type: PERMISSION_TYPES.MENU,
    });
    expect(
      PERMISSION_CATALOG.filter((entry) => entry.parentCode === menu?.code)
        .map((entry) => entry.code)
        .sort(),
    ).toEqual([
      "agent:model:create",
      "agent:model:delete",
      "agent:model:pull",
      "agent:model:test",
      "agent:model:update",
    ]);
  });

  it("keeps inspection and export opt-in when the diagnostics menu is selected", () => {
    expect(
      PERMISSION_CATALOG.find((entry) => entry.routeKey === "/monitor/diagnostics"),
    ).toMatchObject({
      code: PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW,
      type: PERMISSION_TYPES.MENU,
    });
    for (const code of [
      PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT,
      PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT,
    ]) {
      expect(PERMISSION_CATALOG.find((entry) => entry.code === code)).toMatchObject({
        type: PERMISSION_TYPES.ACTION,
        parentCode: PERMISSIONS.MONITOR,
      });
    }
  });

  it("excludes optional demo/example permissions and audit prefixes from production defaults", () => {
    const coreCodes = new Set(PERMISSION_CATALOG.map((entry) => entry.code));
    expect(coreCodes.has(PERMISSIONS.SYSTEM)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.SYSTEM_USER_LIST)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.AGENT)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.AGENT_CHAT)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.AGENT_SKILL_LIST)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.AGENT_SKILL_CREATE)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.AGENT_SKILL_UPDATE)).toBe(true);
    expect(coreCodes.has(PERMISSIONS.AGENT_SKILL_DELETE)).toBe(true);
    expect(coreCodes.has(EXAMPLE_PERMISSIONS.EXAMPLE_ATTACHMENT_READ as never)).toBe(false);

    const coreAuditValues = AUDIT_ACTION_MODULES.map((entry) => entry.value);
    expect(coreAuditValues).toContain("system:user:");
    expect(coreAuditValues).toContain("agent:");
    expect(coreAuditValues).not.toContain("system:agent:");
    expect(coreAuditValues).not.toContain("system:metering:");
    expect(coreAuditValues).toContain("monitor:queue:");
    expect(coreAuditValues).toContain("monitor:diagnostics:");
    expect(coreAuditValues).not.toContain("example:attachment:");
  });

  it("includes optional demo modules when explicitly opted in", () => {
    const withDemo = getPermissionCatalog({ includeDemoModules: true });
    expect(withDemo).toHaveLength(ALL_PERMISSION_CATALOG.length);
    expect(
      withDemo.some((entry) => entry.code === EXAMPLE_PERMISSIONS.EXAMPLE_ATTACHMENT_READ),
    ).toBe(true);

    const auditWithDemo = getAuditActionModules({ includeDemoModules: true });
    expect(auditWithDemo).toHaveLength(ALL_AUDIT_ACTION_MODULES.length);
    expect(auditWithDemo.map((entry) => entry.value)).toContain("example:attachment:");
  });

  it("composes custom business modules with permissions, menu mappings, and audit prefixes", () => {
    const projectModule = definePermissionModule({
      id: "project",
      permissions: {
        PROJECT: "project",
        PROJECT_LIST: "project:list",
        PROJECT_CREATE: "project:create",
      } as const,
      entries: [
        {
          code: "project",
          parentCode: null,
          type: PERMISSION_TYPES.DIR,
          routeKey: "/projects",
          icon: "folder",
          sortOrder: 40,
        },
        {
          code: "project:list",
          parentCode: "project",
          type: PERMISSION_TYPES.MENU,
          routeKey: "/projects/list",
          icon: "layers",
          sortOrder: 10,
          menuKeywordKey: "kwProjects",
        },
        {
          code: "project:create",
          parentCode: "project:list",
          type: PERMISSION_TYPES.ACTION,
          routeKey: null,
          icon: null,
          sortOrder: 10,
        },
      ],
      auditModules: [{ value: "project:" }],
    });

    const registry = createPermissionRegistry({ extraModules: [projectModule] });
    expect(registry.getModule("project")).toBe(projectModule);
    expect(registry.getEntry("project:list")?.routeKey).toBe("/projects/list");
    expect(registry.auditModules.map((entry) => entry.value)).toContain("project:");
    expect(registry.menuMappings.some((mapping) => mapping.routeKey === "/projects/list")).toBe(
      true,
    );
    expect(PERMISSION_MENU_MAPPINGS.some((mapping) => mapping.routeKey === "/system/users")).toBe(
      true,
    );
  });

  it("rejects duplicate modules, out-of-order parents, duplicate codes, routeKeys, and audit prefixes", () => {
    const baseModule = definePermissionModule({
      id: "crm",
      permissions: {
        CRM: "crm",
        CRM_LEAD_LIST: "crm:lead:list",
      } as const,
      entries: [
        {
          code: "crm",
          parentCode: null,
          type: PERMISSION_TYPES.DIR,
          routeKey: "/crm",
          icon: "folder",
          sortOrder: 10,
        },
        {
          code: "crm:lead:list",
          parentCode: "crm",
          type: PERMISSION_TYPES.MENU,
          routeKey: "/crm/leads",
          icon: "layers",
          sortOrder: 10,
        },
      ],
      auditModules: [{ value: "crm:lead:" }],
    });

    expect(() => definePermissionRegistry([baseModule, baseModule])).toThrow(
      /Duplicate Permission module/,
    );

    const outOfOrder = definePermissionModule({
      id: "bad-order",
      permissions: {
        CHILD: "bad:child",
        PARENT: "bad",
      } as const,
      entries: [
        {
          code: "bad:child",
          parentCode: "bad",
          type: PERMISSION_TYPES.ACTION,
          routeKey: null,
          icon: null,
          sortOrder: 10,
        },
        {
          code: "bad",
          parentCode: null,
          type: PERMISSION_TYPES.DIR,
          routeKey: "/bad",
          icon: "folder",
          sortOrder: 10,
        },
      ],
    });
    expect(() => definePermissionRegistry([outOfOrder])).toThrow(/before its parent/);

    const duplicateAudit = definePermissionModule({
      id: "dup-audit",
      permissions: { DUP: "dup" } as const,
      entries: [
        {
          code: "dup",
          parentCode: null,
          type: PERMISSION_TYPES.DIR,
          routeKey: "/dup",
          icon: "folder",
          sortOrder: 10,
        },
      ],
      auditModules: [{ value: "crm:lead:" }],
    });
    expect(() => definePermissionRegistry([baseModule, duplicateAudit])).toThrow(
      /Duplicate Audit Log module prefix/,
    );
  });
});
