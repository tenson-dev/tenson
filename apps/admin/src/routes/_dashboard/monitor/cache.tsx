import { createFileRoute, redirect } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useState } from "react";

import { Can } from "../../../components/can";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard } from "../../../lib/authz";

type CacheNamespaceDescriptor = ApiComponents["schemas"]["CacheNamespaceDescriptor"];
type CacheKeyItem = ApiComponents["schemas"]["CacheKeyItem"];
type CacheNamespaceId = CacheNamespaceDescriptor["id"];

const CACHE_INVALIDATE_KEYS = [
  ["get", "/api/monitor/cache/overview"],
  ["get", "/api/monitor/cache/keys"],
] as const;

function formatTtl(ttlSeconds: number): string {
  if (ttlSeconds === -1) return "永不过期";
  if (ttlSeconds < 0) return "已过期";
  if (ttlSeconds < 60) return `${ttlSeconds}s`;
  if (ttlSeconds < 3600) {
    const mins = Math.floor(ttlSeconds / 60);
    const secs = ttlSeconds % 60;
    return `${mins}m ${secs}s`;
  }
  const hours = Math.floor(ttlSeconds / 3600);
  const mins = Math.floor((ttlSeconds % 3600) / 60);
  return `${hours}h ${mins}m`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  return `${mins} 分钟`;
}

export const Route = createFileRoute("/_dashboard/monitor/cache")({
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.MONITOR_CACHE_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: CacheMonitorPage,
});

function CacheMonitorPage() {
  const [selectedNamespace, setSelectedNamespace] = useState<CacheNamespaceId>("authz");
  const [cursor, setCursor] = useState("0");
  const [cursorHistory, setCursorHistory] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [draftKeyword, setDraftKeyword] = useState("");
  const [inspectTarget, setInspectTarget] = useState<CacheKeyItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [confirmAction, setConfirmAction] = useState<
    | { kind: "key"; item: CacheKeyItem }
    | { kind: "namespace"; spec: CacheNamespaceDescriptor }
    | null
  >(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const overviewQuery = $api.useQuery("get", "/api/monitor/cache/overview");
  const keysQuery = $api.useQuery("get", "/api/monitor/cache/keys", {
    params: {
      query: {
        namespace: selectedNamespace,
        cursor,
        pageSize: 20,
        ...(keyword ? { keyword } : {}),
      },
    },
  });
  const valueQuery = $api.useQuery(
    "get",
    "/api/monitor/cache/value",
    {
      params: { query: { key: inspectTarget?.key ?? "" } },
    },
    {
      enabled: sheetOpen && Boolean(inspectTarget?.key),
    },
  );

  const deleteAction = useApiAction();

  const overview = overviewQuery.data;
  const namespaces = overview?.namespaces ?? [];
  const activeNamespaceSpec =
    namespaces.find((item) => item.id === selectedNamespace) ?? namespaces[0] ?? null;
  const keyItems = keysQuery.data?.items ?? [];

  const selectNamespace = (next: CacheNamespaceId) => {
    setSelectedNamespace(next);
    setCursor("0");
    setCursorHistory([]);
    setKeyword("");
    setDraftKeyword("");
  };

  const handleConfirmDelete = async () => {
    if (!confirmAction) return;

    if (confirmAction.kind === "key") {
      const target = confirmAction.item;
      await deleteAction.run(
        (api) =>
          api.DELETE("/api/monitor/cache/key", {
            params: { query: { key: target.key } },
          }),
        {
          fallbackError: "清理缓存键失败",
          successMessage: `已通过 UNLINK 清理缓存键「${target.displayKey}」`,
          invalidateKeys: CACHE_INVALIDATE_KEYS,
          onSuccess: () => {
            setConfirmOpen(false);
            if (inspectTarget?.key === target.key) {
              setSheetOpen(false);
              setInspectTarget(null);
            }
          },
        },
      );
      return;
    }

    const spec = confirmAction.spec;
    await deleteAction.run(
      (api) =>
        api.DELETE("/api/monitor/cache/namespace/{namespace}", {
          params: { path: { namespace: spec.id } },
        }),
      {
        fallbackError: "清空命名空间缓存失败",
        successMessage: (data) =>
          `已清理命名空间「${spec.label}」下 ${data?.clearedKeys ?? 0} 个缓存键`,
        invalidateKeys: CACHE_INVALIDATE_KEYS,
        onSuccess: () => {
          setConfirmOpen(false);
          setCursor("0");
          setCursorHistory([]);
        },
      },
    );
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">缓存监控</h1>
          <p className="text-xs text-muted-foreground">
            严格基于非阻塞游标 SCAN 巡检受控业务命名空间、通过 UNLINK
            安全清理，并对认证会话与敏感参数值自动脱敏预览。
          </p>
        </div>
        <Button
          onClick={() => {
            void overviewQuery.refetch();
            void keysQuery.refetch();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          刷新状态
        </Button>
      </div>

      {/* Redis runtime KPI cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">Redis 版本 / 运行时长</div>
          <div className="mt-1 text-lg font-semibold">
            {overview ? `v${overview.redisVersion}` : "-"}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            已运行 {overview ? formatUptime(overview.uptimeSeconds) : "-"}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">内存占用 / 峰值</div>
          <div className="mt-1 text-lg font-semibold">{overview?.usedMemoryHuman ?? "-"}</div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            峰值 {overview?.usedMemoryPeakHuman ?? "-"}
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">当前库键总数 / 连接数</div>
          <div className="mt-1 text-lg font-semibold">{overview?.totalKeys ?? "-"}</div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            活跃客户端 {overview?.connectedClients ?? "-"} · {overview?.instantaneousOpsPerSec ?? 0}{" "}
            ops/s
          </div>
        </div>
        <div className="rounded-xl border bg-card p-4 shadow-xs">
          <div className="text-xs text-muted-foreground">缓存命中率</div>
          <div className="mt-1 text-lg font-semibold">
            {overview?.hitRatePercent !== null && overview?.hitRatePercent !== undefined
              ? `${overview.hitRatePercent}%`
              : "暂无统计"}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            命中 {overview?.keyspaceHits ?? 0} / 未命中 {overview?.keyspaceMisses ?? 0}
          </div>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Controlled namespace directory */}
        <aside className="space-y-2 rounded-xl border bg-card p-3 shadow-xs">
          <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
            受控业务命名空间
          </div>
          <div className="space-y-1">
            {namespaces.map((spec) => {
              const active = spec.id === selectedNamespace;
              return (
                <button
                  className={
                    active
                      ? "w-full rounded-lg border border-primary/40 bg-primary/5 p-2.5 text-left transition-colors"
                      : "w-full rounded-lg border border-transparent p-2.5 text-left transition-colors hover:bg-muted/60"
                  }
                  key={spec.id}
                  onClick={() => selectNamespace(spec.id)}
                  type="button"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{spec.label}</span>
                    {spec.sensitive ? <DictBadge variant="warning">脱敏</DictBadge> : null}
                  </div>
                  <code className="mt-1 block font-mono text-[11px] text-muted-foreground">
                    {spec.prefix}*
                  </code>
                  <p className="mt-1 text-[11px] text-muted-foreground">{spec.description}</p>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Cursor-paginated SCAN key browser */}
        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">
                {activeNamespaceSpec?.label ?? "缓存键列表"}{" "}
                <code className="ml-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-normal text-muted-foreground">
                  {activeNamespaceSpec?.prefix ?? ""}*
                </code>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  setCursor("0");
                  setCursorHistory([]);
                  setKeyword(draftKeyword.trim());
                }}
              >
                <input
                  aria-label="按当前命名空间键名过滤"
                  className="h-8 w-52 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  onChange={(event) => setDraftKeyword(event.target.value)}
                  placeholder="过滤键名关键字..."
                  type="search"
                  value={draftKeyword}
                />
                <Button size="xs" type="submit" variant="outline">
                  扫描
                </Button>
              </form>

              <Can permission={PERMISSIONS.MONITOR_CACHE_DELETE}>
                {activeNamespaceSpec ? (
                  <Button
                    onClick={() => {
                      setConfirmAction({ kind: "namespace", spec: activeNamespaceSpec });
                      setConfirmOpen(true);
                    }}
                    size="xs"
                    type="button"
                    variant="destructive"
                  >
                    清空命名空间
                  </Button>
                ) : null}
              </Can>
            </div>
          </div>

          {keysQuery.isError ? (
            <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
              <span>扫描缓存键失败，请稍后重试。</span>
              <Button
                onClick={() => void keysQuery.refetch()}
                size="xs"
                type="button"
                variant="outline"
              >
                重试
              </Button>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-lg border border-border/70">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border/70 bg-muted/40 text-[11px] text-muted-foreground">
                  <th className="px-3 py-2 font-medium">缓存键</th>
                  <th className="px-3 py-2 font-medium">类型</th>
                  <th className="px-3 py-2 font-medium">剩余 TTL</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {keysQuery.isPending ? (
                  <tr>
                    <td className="px-3 py-8 text-center text-muted-foreground" colSpan={4}>
                      正在通过 SCAN 游标读取缓存键...
                    </td>
                  </tr>
                ) : keyItems.length === 0 ? (
                  <tr>
                    <td className="px-3 py-8 text-center text-muted-foreground" colSpan={4}>
                      {keysQuery.data?.hasMore
                        ? "本批次 SCAN 未匹配到关键字，请点击下方「继续 SCAN 下一批」继续扫描"
                        : "当前命名空间下暂无匹配的缓存键"}
                    </td>
                  </tr>
                ) : (
                  keyItems.map((item) => (
                    <tr className="hover:bg-muted/30" key={item.key}>
                      <td className="max-w-md truncate px-3 py-2 font-mono text-xs">
                        {item.displayKey}
                      </td>
                      <td className="px-3 py-2">
                        <DictBadge variant="secondary">{item.type}</DictBadge>
                      </td>
                      <td className="px-3 py-2 font-mono text-muted-foreground">
                        {formatTtl(item.ttlSeconds)}
                      </td>
                      <td aria-label="缓存键操作" className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            onClick={() => {
                              setInspectTarget(item);
                              setSheetOpen(true);
                            }}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            查看值
                          </Button>
                          <Can permission={PERMISSIONS.MONITOR_CACHE_DELETE}>
                            <Button
                              onClick={() => {
                                setConfirmAction({ kind: "key", item });
                                setConfirmOpen(true);
                              }}
                              size="xs"
                              type="button"
                              variant="destructive"
                            >
                              删除
                            </Button>
                          </Can>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              当前 SCAN 游标：<code className="font-mono">{cursor}</code> · 本批次返回{" "}
              {keyItems.length} 条
            </span>
            <div className="flex items-center gap-2">
              <Button
                disabled={cursorHistory.length === 0}
                onClick={() => {
                  const prev = cursorHistory[cursorHistory.length - 1] ?? "0";
                  setCursorHistory((list) => list.slice(0, -1));
                  setCursor(prev);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                上一批
              </Button>
              <Button
                disabled={cursor === "0" && cursorHistory.length === 0}
                onClick={() => {
                  setCursor("0");
                  setCursorHistory([]);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                回到起点
              </Button>
              <Button
                disabled={!keysQuery.data?.hasMore}
                onClick={() => {
                  if (!keysQuery.data?.hasMore) return;
                  setCursorHistory((list) => [...list, cursor]);
                  setCursor(keysQuery.data.nextCursor);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                继续 SCAN 下一批
              </Button>
            </div>
          </div>
        </section>
      </div>

      {/* Redacted value inspector sheet */}
      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl" side="right">
          <SheetHeader className="border-b border-border/70 pb-4">
            <SheetTitle>缓存键详情</SheetTitle>
            <SheetDescription>
              <code className="font-mono text-xs">{inspectTarget?.displayKey ?? ""}</code>
            </SheetDescription>
          </SheetHeader>

          <div className="space-y-4 p-6 text-xs">
            {valueQuery.isPending ? (
              <div className="h-40 animate-pulse rounded-lg bg-muted" />
            ) : valueQuery.isError ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-destructive">
                读取缓存值失败，该键可能已过期或已被清理。
              </div>
            ) : valueQuery.data ? (
              <>
                <div className="grid grid-cols-3 gap-3 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <div className="text-[11px] text-muted-foreground">数据类型</div>
                    <div className="mt-0.5 font-mono font-medium">{valueQuery.data.type}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">剩余 TTL</div>
                    <div className="mt-0.5 font-mono font-medium">
                      {formatTtl(valueQuery.data.ttlSeconds)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">原始大小</div>
                    <div className="mt-0.5 font-mono font-medium">
                      {valueQuery.data.sizeBytes} B
                    </div>
                  </div>
                </div>

                {valueQuery.data.redacted ? (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">
                    已启用敏感字段自动脱敏（会话令牌、密码与敏感系统参数值均已遮蔽）。
                  </div>
                ) : null}

                <pre className="max-h-[480px] overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
                  {valueQuery.data.preview}
                </pre>
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        confirmText={confirmAction?.kind === "namespace" ? "确认清空命名空间" : "确认删除"}
        description={
          confirmAction?.kind === "namespace"
            ? confirmAction.spec.id === "auth"
              ? `高风险提示：清空「${confirmAction.spec.label}」(${confirmAction.spec.prefix}*) 将导致所有在线用户认证会话缓存失效并触发重校验/下线，确认继续吗？`
              : `确认通过 SCAN + UNLINK 清空命名空间「${confirmAction.spec.label}」(${confirmAction.spec.prefix}*) 下的全部缓存键吗？`
            : confirmAction
              ? `确认通过非阻塞 UNLINK 删除缓存键「${confirmAction.item.displayKey}」吗？`
              : undefined
        }
        loading={deleteAction.pending}
        onConfirm={handleConfirmDelete}
        onOpenChange={setConfirmOpen}
        open={confirmOpen}
        title={confirmAction?.kind === "namespace" ? "清空命名空间缓存" : "删除缓存键"}
        variant="destructive"
      />
    </div>
  );
}
