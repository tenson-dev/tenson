import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { ApiKeysPanel } from "../../../components/account/api-keys-panel";
import { Can } from "../../../components/auth/can";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../../components/feedback/query-error-alert";
import { preloadPhoneInput } from "../../../components/form/admin-form";
import { UserImportDialog } from "../../../components/system/user-import-dialog";
import { UserList, type UserConfirmAction } from "../../../components/system/user-list";
import {
  type AssignableRole,
  CreateUserDialog,
  EditUserDialog,
  ResetPasswordDialog,
  RevealPhoneDialog,
  type UserItem,
} from "../../../components/system/user-modals";
import { useDepartmentTree } from "../../../components/table/department-filter-sidebar";
import {
  AdminPage,
  type ServerTableSelectionHandle,
} from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useAuthz, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { usersTableSearch } from "../../../lib/users/table-search";

const EMPTY_ROLES: AssignableRole[] = [];

export const Route = createFileRoute("/_dashboard/system/users")({
  validateSearch: usersTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_USER_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.users.title") }],
  }),
  component: UsersPage,
});

function UsersPage() {
  const { publicSettings, session } = Route.useRouteContext();
  const credentials = useTranslations("credentials");
  const tSystem = useTranslations("system");
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const queryClient = useQueryClient();
  const authz = useAuthz();
  const controls = useMemo(
    () =>
      usersTableSearch.createControls(rawSearch, (update, replace) => {
        void navigate({ search: update, replace });
      }),
    [rawSearch, navigate],
  );
  const { search } = controls;

  const { departments, tree: deptTreeOptions } = useDepartmentTree();
  const canCreate = useHasPermission(PERMISSIONS.SYSTEM_USER_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.SYSTEM_USER_UPDATE);
  const rolesQuery = $api.useQuery(
    "get",
    "/api/roles/options",
    {},
    { enabled: canCreate || canUpdate },
  );
  const roles = rolesQuery.data?.items ?? EMPTY_ROLES;
  const assignableRoles = useMemo(
    () => roles.filter((role) => authz?.isSuperAdmin || role.code !== SUPER_ADMIN_ROLE_CODE),
    [roles, authz?.isSuperAdmin],
  );

  const [creation, setCreation] = useState<"user" | "service" | null>(null);
  const [keyTarget, setKeyTarget] = useState<UserItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const importLink = useLocation({ select: (location) => location.hash === "imports" });
  const selectionRef = useRef<ServerTableSelectionHandle>(null);
  const removeSelectedUser = (id: string) => selectionRef.current?.removeRow(id);
  const [createDefaultDeptId, setCreateDefaultDeptId] = useState<number | null>(null);
  const [editTarget, setEditTarget] = useState<UserItem | null>(null);
  const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
  const [revealPhoneTarget, setRevealPhoneTarget] = useState<UserItem | null>(null);
  const userConfirm = useConfirmAction<UserConfirmAction>();

  const openCreateModal = (kind: "user" | "service") => {
    setCreateDefaultDeptId(search.deptId ?? authz?.deptId ?? departments[0]?.id ?? null);
    setCreation(kind);
  };

  return (
    <AdminPage
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Can permission={PERMISSIONS.SYSTEM_USER_IMPORT}>
            <Button onClick={() => setImportOpen(true)} size="sm" type="button" variant="outline">
              {tSystem("users.import")}
            </Button>
          </Can>
          {session.impersonatedBy === null && (
            <Can permission={PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS}>
              <Can permission={PERMISSIONS.SYSTEM_USER_CREATE}>
                <Button
                  onClick={() => openCreateModal("service")}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {credentials("createService")}
                </Button>
              </Can>
            </Can>
          )}
          <Can permission={PERMISSIONS.SYSTEM_USER_CREATE}>
            <Button
              onClick={() => openCreateModal("user")}
              onFocus={preloadPhoneInput}
              onPointerEnter={preloadPhoneInput}
              size="sm"
              type="button"
            >
              {tSystem("users.create")}
            </Button>
          </Can>
        </div>
      }
      description={tSystem("users.description")}
      title={tSystem("users.title")}
    >
      {(canCreate || canUpdate) && rolesQuery.isError ? (
        <QueryErrorAlert
          message={tSystem("roles.loadFailed")}
          onRetry={() => void rolesQuery.refetch()}
        />
      ) : null}
      <UserList
        controls={controls}
        selectionRef={selectionRef}
        deptTreeOptions={deptTreeOptions}
        onEdit={setEditTarget}
        onManageKeys={setKeyTarget}
        impersonating={session.impersonatedBy !== null}
        onResetPassword={setResetTarget}
        onRevealPhone={setRevealPhoneTarget}
        onConfirm={userConfirm.request}
      />

      <CreateUserDialog
        assignableRoles={
          creation === "service"
            ? assignableRoles.filter((role) => role.code !== SUPER_ADMIN_ROLE_CODE)
            : assignableRoles
        }
        serviceAccount={creation === "service"}
        defaultDeptId={createDefaultDeptId}
        deptTreeOptions={deptTreeOptions}
        onOpenChange={(open) => !open && setCreation(null)}
        open={creation !== null}
        passwordMinLength={publicSettings.passwordMinLength}
      />

      <Dialog open={keyTarget !== null} onOpenChange={(open) => !open && setKeyTarget(null)}>
        <DialogContent className="flex max-h-dvh flex-col sm:max-w-2xl">
          <DialogHeader className="pr-8">
            <DialogTitle>{keyTarget?.name}</DialogTitle>
          </DialogHeader>
          <ScrollArea className="min-h-0">
            {keyTarget && <ApiKeysPanel userId={keyTarget.id} />}
          </ScrollArea>
        </DialogContent>
      </Dialog>

      <Can permission={PERMISSIONS.SYSTEM_USER_IMPORT}>
        <UserImportDialog
          open={importOpen || importLink}
          onOpenChange={(open) => {
            setImportOpen(open);
            if (!open && importLink) void navigate({ hash: "", search: true, replace: true });
          }}
        />
      </Can>

      <EditUserDialog
        assignableRoles={
          editTarget?.serviceAccount
            ? assignableRoles.filter((role) => role.code !== SUPER_ADMIN_ROLE_CODE)
            : assignableRoles
        }
        deptTreeOptions={deptTreeOptions}
        onClose={() => setEditTarget(null)}
        target={editTarget}
        onSaved={(id) => {
          removeSelectedUser(id);
          if (id === authz?.userId) void router.invalidate();
        }}
      />

      <ResetPasswordDialog
        onClose={() => setResetTarget(null)}
        passwordMinLength={publicSettings.passwordMinLength}
        target={resetTarget}
        onSaved={removeSelectedUser}
      />

      <RevealPhoneDialog onClose={() => setRevealPhoneTarget(null)} target={revealPhoneTarget} />

      <ConfirmActionDialog
        confirmText={(action) =>
          action.kind === "delete"
            ? tSystem("common.deleteConfirm")
            : action.kind === "reset-mfa"
              ? tSystem("users.resetMfaConfirm")
              : action.kind === "impersonate"
                ? tSystem("users.impersonateStart")
                : action.user.banned
                  ? tSystem("users.enableConfirm")
                  : tSystem("users.disableConfirm")
        }
        controller={userConfirm}
        description={(action) =>
          action.kind === "delete"
            ? tSystem("users.deleteDescription", { name: action.user.name })
            : action.kind === "reset-mfa"
              ? tSystem("users.resetMfaDescription", { name: action.user.name })
              : action.kind === "impersonate"
                ? tSystem("users.impersonateDescription", { name: action.user.name })
                : action.user.banned
                  ? tSystem("users.enableDescription", { name: action.user.name })
                  : tSystem("users.disableDescription", { name: action.user.name })
        }
        onConfirm={(action, run) => {
          if (action.kind === "reset-mfa") {
            const target = action.user;
            return run(
              (api) =>
                api.POST("/api/users/{id}/reset-mfa", {
                  params: { path: { id: target.id } },
                }),
              {
                fallbackError: tSystem("users.resetMfaFailed"),
                successMessage: tSystem("users.mfaResetSuccess", { name: target.name }),
                invalidateKeys: INVALIDATE_SCOPES.users,
              },
            );
          }

          if (action.kind === "status") {
            const target = action.user;
            const nextBanned = !target.banned;
            return run(
              (api) =>
                api.POST("/api/users/{id}/status", {
                  params: { path: { id: target.id } },
                  body: {
                    banned: nextBanned,
                  },
                }),
              {
                fallbackError: tSystem("users.statusFailed"),
                successMessage: nextBanned
                  ? tSystem("users.statusDisabled", { name: target.name })
                  : tSystem("users.statusEnabled", { name: target.name }),
                invalidateKeys: INVALIDATE_SCOPES.users,
                onSuccess: () => removeSelectedUser(target.id),
              },
            );
          }

          if (action.kind === "impersonate") {
            const target = action.user;
            return run(
              (api) =>
                api.POST("/api/users/{id}/impersonate", {
                  params: { path: { id: target.id } },
                }),
              {
                fallbackError: tSystem("users.impersonateFailed"),
                successMessage: tSystem("users.impersonated", { name: target.name }),
                onSuccess: async () => {
                  queryClient.clear();
                  await router.invalidate();
                  await router.navigate({ to: "/" });
                },
              },
            );
          }

          const target = action.user;
          return run(
            (api) =>
              api.DELETE("/api/users/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: tSystem("users.deleteFailed"),
              successMessage: tSystem("users.deleted", { name: target.name }),
              onSuccess: () => removeSelectedUser(target.id),
              invalidateKeys: INVALIDATE_SCOPES.users,
            },
          );
        }}
        title={(action) =>
          action.kind === "delete"
            ? tSystem("users.delete")
            : action.kind === "reset-mfa"
              ? tSystem("users.resetMfa")
              : action.kind === "impersonate"
                ? tSystem("users.impersonate")
                : action.user.banned
                  ? tSystem("users.enable")
                  : tSystem("users.disable")
        }
        variant={(action) =>
          action.kind === "delete" ||
          action.kind === "reset-mfa" ||
          (action.kind === "status" && !action.user.banned)
            ? "destructive"
            : "default"
        }
      />
    </AdminPage>
  );
}
