import { PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { expect, it } from "vitest";

import {
  canInspectDiagnosisKeys,
  explainVerdict,
  explainPermissions,
} from "../../../src/modules/authz/diagnosis";

const codes = [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_DEPT_LIST] as const;
const active = {
  id: 1,
  userId: "target",
  code: "reader",
  name: "Reader",
  dataScope: "SELF",
  status: "active",
} as const;
const disabled = { ...active, id: 2, code: "former", status: "disabled" } as const;
const bindings = new Map([
  [1, { permissionCodes: [codes[0], "removed"], customDeptIds: [] }],
  [2, { permissionCodes: [...codes], customDeptIds: [] }],
]);
it("distinguishes inactive Permission sources from API Key exclusions", () => {
  const items = explainPermissions(codes, [active, disabled], bindings, false, [codes[1]]);
  expect(items).toHaveLength(2);
  expect(items.find((item) => item.code === codes[0])).toMatchObject({
    sourceRoleIds: [1],
    disabledRoleIds: [2],
    effective: false,
    excludedByApiKey: true,
  });
  expect(items.find((item) => item.code === codes[1])).toMatchObject({
    sourceRoleIds: [],
    disabledRoleIds: [2],
    effective: false,
    excludedByApiKey: false,
  });
  expect(explainPermissions(codes, [active], bindings, true)[0]?.effective).toBe(false);
});
it("expands the Super Admin Role before applying the API Key subset", () => {
  const items = explainPermissions(
    codes,
    [{ ...active, code: SUPER_ADMIN_ROLE_CODE }],
    new Map(),
    false,
    [codes[0]],
  );
  expect(items.filter((item) => item.effective).map((item) => item.code)).toEqual([codes[0]]);
  expect(items.every((item) => item.sourceRoleIds.includes(1))).toBe(true);
});

it("isolates human API Keys during Impersonation and allows scoped Service Account diagnostics", () => {
  const actor = { userId: "operator", isSuperAdmin: false };
  const owner = { id: actor.userId, serviceAccount: false };
  const peer = { id: "peer", serviceAccount: false };
  expect(canInspectDiagnosisKeys(actor, owner, false)).toBe(true);
  expect(canInspectDiagnosisKeys(actor, owner, true)).toBe(false);
  expect(canInspectDiagnosisKeys(actor, peer, false)).toBe(false);
  expect(canInspectDiagnosisKeys({ ...actor, isSuperAdmin: true }, peer, false)).toBe(true);
  expect(canInspectDiagnosisKeys(actor, { ...peer, serviceAccount: true }, false)).toBe(true);
});

it("does not let SELF ambiguity override account, Permission or API Key denials", () => {
  const grants = explainPermissions(codes, [active, disabled], bindings, false, [codes[0]]);
  expect(explainVerdict(false, codes[0], grants, "conditional").verdict).toBe("conditional");
  expect(explainVerdict(false, codes[0], grants, "denied").reason).toBe("scope_denied");
  expect(explainVerdict(true, codes[0], grants, "conditional").reason).toBe("user_disabled");
  expect(explainVerdict(false, codes[1], grants, "conditional").reason).toBe("permission_missing");
  const narrowed = explainPermissions(codes, [active], bindings, false, []);
  expect(explainVerdict(false, codes[0], narrowed, "allowed").reason).toBe("api_key_restricted");
});
