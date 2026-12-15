import { LiteDebouncer } from "@tanstack/pacer-lite";
import { PERMISSIONS } from "@workspace/shared";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "./api";
import { useHasPermission } from "./authz";

const RESULT_LIMIT = 5;

export function useCommandEntitySearch(query: string, open: boolean) {
  const t = useTranslations("shell");
  const term = query.trim();
  const [keyword, setKeyword] = useState("");
  const delay = useMemo(() => new LiteDebouncer(setKeyword, { wait: 250 }), []);
  useEffect(() => {
    delay.maybeExecute(term);
    return delay.cancel;
  }, [delay, term]);

  const searching = open && term.length > 0 && !term.startsWith("/");
  const ready = searching && term === keyword;
  const canSearchUsers = useHasPermission(PERMISSIONS.SYSTEM_USER_LIST);
  const canSearchDepartments = useHasPermission(PERMISSIONS.SYSTEM_DEPT_LIST);
  const users = $api.useQuery(
    "get",
    "/api/users",
    { params: { query: { keyword, page: 1, pageSize: RESULT_LIMIT } } },
    { enabled: ready && canSearchUsers },
  );
  const departments = $api.useQuery(
    "get",
    "/api/departments",
    { params: { query: { keyword } } },
    { enabled: ready && canSearchDepartments },
  );

  return {
    pending:
      searching &&
      ((canSearchUsers && (!ready || users.isFetching)) ||
        (canSearchDepartments && (!ready || departments.isFetching))),
    failed:
      ready && ((canSearchUsers && users.isError) || (canSearchDepartments && departments.isError)),
    groups: [
      {
        id: "users",
        title: t("commandUsers"),
        to: "/system/users",
        items:
          ready && canSearchUsers
            ? (users.data?.items.map(({ id, name, username }) => ({
                id,
                label: `${name} (@${username})`,
                keyword: username,
              })) ?? [])
            : [],
      },
      {
        id: "departments",
        title: t("commandDepartments"),
        to: "/system/departments",
        items:
          ready && canSearchDepartments
            ? (departments.data?.items.slice(0, RESULT_LIMIT).map(({ id, name, path }) => ({
                id,
                label: `${name} · ${path}`,
                keyword: path,
              })) ?? [])
            : [],
      },
    ] as const,
  };
}
