import { Add01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/auth/can";
import { DictionaryItemsPanel } from "../../../components/system/dictionaries/dictionary-items-panel";
import {
  DirectorySidebar,
  useDictionaryDirectory,
} from "../../../components/system/dictionaries/directory-sidebar";
import {
  DictTypeFormDialog,
  type DictTypeItem,
} from "../../../components/system/dictionary-modals";
import { AdminPage } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { useApiAction } from "../../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/system/dictionaries")({
  validateSearch: (search: Record<string, unknown>): { keyword?: string; typeId?: number } => {
    const rawKeyword = typeof search.keyword === "string" ? search.keyword.trim() : "";
    const rawTypeId = Number(search.typeId);
    return {
      ...(rawKeyword.length > 0 ? { keyword: rawKeyword } : {}),
      ...(Number.isInteger(rawTypeId) && rawTypeId > 0 ? { typeId: rawTypeId } : {}),
    };
  },
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_DICT_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.dictionaries.title") }],
  }),
  component: DictionariesPage,
});

function DictionariesPage() {
  const tSystem = useTranslations("system");
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const keyword = search.keyword ?? "";
  const [createdType, setCreatedType] = useState<DictTypeItem>();
  const directory = useDictionaryDirectory(keyword, search.typeId, createdType);
  const [typeDialogOpen, setTypeDialogOpen] = useState(false);
  const [editingType, setEditingType] = useState<DictTypeItem | null>(null);
  const refreshAction = useApiAction();

  const updateKeyword = (nextValue: string) => {
    const nextKeyword = nextValue.trim();
    void navigate({
      search: nextKeyword ? { keyword: nextKeyword } : {},
      replace: true,
    });
  };

  const handleRefreshCache = async () => {
    await refreshAction.run((api) => api.POST("/api/dictionaries/refresh-cache"), {
      fallbackError: tSystem("dictionaries.refreshFailed"),
      successMessage: (data) =>
        tSystem("dictionaries.refreshed", { count: data?.clearedKeys ?? 0 }),
      invalidateKeys: INVALIDATE_SCOPES.dictionaryLookup,
    });
  };

  return (
    <AdminPage
      actions={
        <>
          <Can permission={PERMISSIONS.SYSTEM_DICT_REFRESH}>
            <Button
              disabled={refreshAction.pending}
              onClick={() => {
                void handleRefreshCache();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <HugeiconsIcon
                aria-hidden="true"
                className={cn("size-3.5", refreshAction.pending && "animate-spin")}
                icon={RefreshIcon}
                strokeWidth={1.8}
              />
              {refreshAction.pending
                ? tSystem("common.refreshing")
                : tSystem("common.refreshCache")}
            </Button>
          </Can>
          <Can permission={PERMISSIONS.SYSTEM_DICT_CREATE}>
            <Button
              onClick={() => {
                setEditingType(null);
                setTypeDialogOpen(true);
              }}
              size="sm"
              type="button"
            >
              <HugeiconsIcon
                aria-hidden="true"
                className="size-3.5"
                icon={Add01Icon}
                strokeWidth={2}
              />
              {tSystem("dictionaries.create")}
            </Button>
          </Can>
        </>
      }
      description={tSystem("dictionaries.description")}
      title={tSystem("dictionaries.title")}
    >
      <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start">
        <DirectorySidebar
          directory={directory}
          updateKeyword={updateKeyword}
          onSelect={(typeId) => void navigate({ search: { ...search, typeId } })}
        />
        <DictionaryItemsPanel
          selectedType={directory.selectedType}
          onEdit={(type) => {
            setEditingType(type);
            setTypeDialogOpen(true);
          }}
          onDeleted={(id) => {
            if (createdType?.id === id) setCreatedType(undefined);
            if (search.typeId === id) void navigate({ search: keyword ? { keyword } : {} });
          }}
        />
      </div>

      <DictTypeFormDialog
        editing={editingType}
        onCreated={(created) => {
          setCreatedType(created);
          void navigate({ search: { typeId: created.id } });
        }}
        onOpenChange={setTypeDialogOpen}
        open={typeDialogOpen}
      />
    </AdminPage>
  );
}
