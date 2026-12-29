import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { toast } from "@tenson/ui/components/toast";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../../components/feedback/query-error-alert";
import { RefreshButton } from "../../../components/feedback/refresh-button";
import {
  useCacheInspector,
  CacheKeyInspector,
} from "../../../components/monitor/cache/key-inspector";
import { useCacheKeys, CacheKeyTable } from "../../../components/monitor/cache/key-table";
import { NamespaceSidebar } from "../../../components/monitor/cache/namespace-sidebar";
import { CacheOverview } from "../../../components/monitor/cache/overview";
import type {
  CacheNamespaceId,
  CacheConfirmAction,
  CacheKeyItem,
} from "../../../components/monitor/cache/types";
import { AdminPage } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";

export const Route = createFileRoute("/_dashboard/monitor/cache")({
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_CACHE_LIST),
  component: CacheMonitorPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.cacheMonitoring") }],
  }),
});

function CacheMonitorPage() {
  const t = useTranslations("operations");
  const canDeleteCache = useHasPermission(PERMISSIONS.MONITOR_CACHE_DELETE);
  const [selectedNamespace, setSelectedNamespace] = useState<CacheNamespaceId>("authz");
  const namespaceFilterId = useId();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const deleteConfirm = useConfirmAction<CacheConfirmAction>();

  const overviewQuery = $api.useQuery("get", "/api/monitor/cache/overview");
  const keys = useCacheKeys(selectedNamespace);
  const { keysQuery, setCursor, setCursorHistory, setKeyword, setDraftKeyword } = keys;
  const inspector = useCacheInspector();
  const { inspectTarget, setInspectTarget, setSheetOpen } = inspector;
  const overview = overviewQuery.data;
  const namespaces = overview?.namespaces ?? [];
  const activeNamespaceSpec =
    namespaces.find((item) => item.id === selectedNamespace) ?? namespaces[0] ?? null;
  const isRefreshing = overviewQuery.isFetching || keysQuery.isFetching;
  const selectNamespace = (next: CacheNamespaceId) => {
    setSelectedNamespace(next);
    setCursor("0");
    setCursorHistory([]);
    setKeyword("");
    setDraftKeyword("");
  };
  // 脱敏后的键名可能相同。操作句柄只用于区分反馈行，复制和提示都只用展示名。
  const handleCopyKey = async ({ key, displayKey }: CacheKeyItem) => {
    try {
      await navigator.clipboard.writeText(displayKey);
      setCopiedKey(key);
      toast.success(t("cacheKeyCopied", { key: displayKey }));
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  return (
    <AdminPage
      actions={
        <RefreshButton
          onRefresh={() => {
            void overviewQuery.refetch();
            void keysQuery.refetch();
          }}
          refreshing={isRefreshing}
        />
      }
      description={t("cacheDescription")}
      title={t("cacheMonitoring")}
    >
      {overviewQuery.isError ? (
        <QueryErrorAlert
          message={t("cacheOverviewLoadFailed")}
          onRetry={() => void overviewQuery.refetch()}
        />
      ) : null}

      <CacheOverview overview={overview} pending={overviewQuery.isPending} />
      <div className="grid gap-4 lg:grid-cols-[296px_minmax(0,1fr)] lg:items-start">
        <NamespaceSidebar
          namespaces={namespaces}
          pending={overviewQuery.isPending}
          namespaceFilterId={namespaceFilterId}
          selectedNamespace={selectedNamespace}
          selectNamespace={selectNamespace}
        />
        <CacheKeyTable
          keys={keys}
          openInspector={inspector.openInspector}
          activeNamespaceSpec={activeNamespaceSpec}
          canDeleteCache={canDeleteCache}
          copiedKey={copiedKey}
          handleCopyKey={handleCopyKey}
          deleteConfirm={deleteConfirm}
        />
      </div>
      <CacheKeyInspector
        inspector={inspector}
        activeNamespaceSpec={activeNamespaceSpec}
        canDeleteCache={canDeleteCache}
        copiedKey={copiedKey}
        handleCopyKey={handleCopyKey}
        deleteConfirm={deleteConfirm}
      />
      <ConfirmActionDialog
        confirmText={(action) =>
          action.kind === "namespace" ? t("confirmClearingNamespace") : t("confirmDeletion")
        }
        controller={deleteConfirm}
        description={(action) =>
          action.kind === "namespace"
            ? t("confirmClearCacheNamespace", {
                namespace: action.spec.label,
                prefix: action.spec.prefix,
              })
            : t("confirmDeleteCacheKey", { key: action.item.displayKey })
        }
        onConfirm={(action, run) => {
          if (action.kind === "key") {
            const target = action.item;
            return run(
              (api) =>
                api.DELETE("/api/monitor/cache/key", {
                  params: { query: { key: target.key } },
                }),
              {
                fallbackError: t("cacheKeyDeleteFailed"),
                successMessage: t("cacheKeyDeleted", { key: target.displayKey }),
                invalidateKeys: INVALIDATE_SCOPES.cache,
                onSuccess: () => {
                  if (inspectTarget?.key === target.key) {
                    setSheetOpen(false);
                    setInspectTarget(null);
                  }
                },
              },
            );
          }

          const spec = action.spec;
          return run(
            (api) =>
              api.DELETE("/api/monitor/cache/namespace/{namespace}", {
                params: { path: { namespace: spec.id } },
              }),
            {
              fallbackError: t("cacheNamespaceClearFailed"),
              successMessage: (data) =>
                t("cacheNamespaceCleared", {
                  namespace: spec.label,
                  count: data?.clearedKeys ?? 0,
                }),
              invalidateKeys: INVALIDATE_SCOPES.cache,
              onSuccess: () => {
                setCursor("0");
                setCursorHistory([]);
              },
            },
          );
        }}
        title={(action) =>
          action.kind === "namespace" ? t("clearNamespaceCache") : t("deleteCacheKey")
        }
      />
    </AdminPage>
  );
}
