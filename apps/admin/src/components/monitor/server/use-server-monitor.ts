import { useState } from "react";

import { $api } from "../../../lib/api/client";
import { resolveServerRefreshInterval } from "../../../lib/i18n/format";
import { appendMonitorSample, type MonitorTrendSample } from "../server-monitor-helpers";

export function useServerMonitor(refreshIntervalMs: number) {
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [trendState, setTrendState] = useState<{
    nodeId: string | null;
    lastCollectedAt: string | null;
    samples: MonitorTrendSample[];
  }>({ nodeId: null, lastCollectedAt: null, samples: [] });

  const serverQuery = $api.useQuery(
    "get",
    "/api/monitor/server",
    {},
    {
      refetchInterval: resolveServerRefreshInterval(refreshIntervalMs),
    },
  );

  const nodes = serverQuery.data?.nodes;
  const data = nodes?.find((node) => node.id === selectedNodeId) ?? nodes?.[0];

  if (data && (data.id !== trendState.nodeId || data.collectedAt !== trendState.lastCollectedAt)) {
    setTrendState({
      nodeId: data.id,
      lastCollectedAt: data.collectedAt,
      samples: appendMonitorSample(trendState.nodeId === data.id ? trendState.samples : [], {
        collectedAt: data.collectedAt,
        cpuPercent: Number(data.cpu.usagePercent.toFixed(1)),
        memoryPercent: Number(data.memory.usagePercent.toFixed(1)),
      }),
    });
  }
  const trendHistory = trendState.samples;

  return { serverQuery, nodes, data, setSelectedNodeId, trendHistory };
}

// 查询客户端会把 loadAvg 元组推断为数组，面板直接沿用查询结果的类型。
export type ServerNode = NonNullable<ReturnType<typeof useServerMonitor>["data"]>;
