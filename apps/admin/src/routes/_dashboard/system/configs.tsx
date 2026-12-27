import { createFileRoute, redirect } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { evaluatePermissionGuard } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/system/configs")({
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.SYSTEM_CONFIG_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
    throw redirect({
      to: "/system/settings",
      search: { group: "configs" },
      replace: true,
    });
  },
  component: () => null,
});
