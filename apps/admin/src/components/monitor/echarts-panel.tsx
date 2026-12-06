import { BarChart, GaugeChart } from "echarts/charts";
import { GridComponent, TitleComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef, useState } from "react";

echarts.use([
  GaugeChart,
  BarChart,
  TooltipComponent,
  GridComponent,
  TitleComponent,
  CanvasRenderer,
]);

export interface EChartsInstanceLike {
  setOption: (option: EChartsCoreOption, notMerge?: boolean) => void;
  resize: () => void;
  dispose: () => void;
}

export type EChartsInitFn = (container: HTMLElement, theme?: "dark") => EChartsInstanceLike;

export interface ResizeObserverLike {
  observe: (target: Element) => void;
  disconnect: () => void;
}

export interface EChartsPanelProps {
  option: EChartsCoreOption;
  className?: string;
  height?: number;
  ariaLabel?: string;
  /** Optional factory seam for unit testing chart lifecycle without canvas. */
  initChart?: EChartsInitFn;
}

const defaultInitChart: EChartsInitFn = (container, theme) =>
  echarts.init(container, theme) as unknown as EChartsType;

function detectDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.classList.contains("dark")) return true;
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    !document.documentElement.classList.contains("light")
  ) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  return false;
}

/**
 * Pure lifecycle controller for binding an ECharts instance to a DOM container with automatic
 * `ResizeObserver` resizing and guaranteed `dispose()` cleanup.
 */
export function mountEChartsInstance(
  el: HTMLElement,
  options: {
    theme?: "dark";
    initialOption?: EChartsCoreOption;
    initChart?: EChartsInitFn;
    createResizeObserver?: (onResize: () => void) => ResizeObserverLike | null;
    addWindowResize?: (handler: () => void) => () => void;
  } = {},
): { chart: EChartsInstanceLike; cleanup: () => void } {
  const initChart = options.initChart ?? defaultInitChart;
  const chart = initChart(el, options.theme);

  if (options.initialOption) {
    chart.setOption({ backgroundColor: "transparent", ...options.initialOption }, true);
  }

  const handleResize = () => {
    chart.resize();
  };

  const observer =
    options.createResizeObserver !== undefined
      ? options.createResizeObserver(handleResize)
      : typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(handleResize)
        : null;

  let removeWindowResize: (() => void) | null = null;
  if (observer) {
    observer.observe(el);
  } else if (options.addWindowResize) {
    removeWindowResize = options.addWindowResize(handleResize);
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", handleResize);
    removeWindowResize = () => window.removeEventListener("resize", handleResize);
  }

  let disposed = false;
  return {
    chart,
    cleanup: () => {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      removeWindowResize?.();
      chart.dispose();
    },
  };
}

export const SERVER_REFRESH_INTERVAL_OPTIONS = [
  { label: "自动刷新：关闭", value: 0 },
  { label: "每 5 秒刷新", value: 5_000 },
  { label: "每 10 秒刷新", value: 10_000 },
  { label: "每 30 秒刷新", value: 30_000 },
] as const;

const ALLOWED_REFRESH_INTERVALS = new Set<number>(
  SERVER_REFRESH_INTERVAL_OPTIONS.map((opt) => opt.value),
);

/**
 * Converts a selected refresh interval in milliseconds to a TanStack Query `refetchInterval`.
 */
export function resolveServerRefreshInterval(intervalMs: number): number | false {
  if (!ALLOWED_REFRESH_INTERVALS.has(intervalMs) || intervalMs <= 0) {
    return false;
  }
  return intervalMs;
}

/**
 * Client-safe, theme-aware responsive ECharts container with `ResizeObserver` resizing and strict
 * `dispose()` cleanup on unmount. Never touches browser APIs during SSR.
 */
export function EChartsPanel({
  option,
  className,
  height = 240,
  ariaLabel,
  initChart = defaultInitChart,
}: EChartsPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<EChartsInstanceLike | null>(null);
  const [isDark, setIsDark] = useState<boolean>(detectDarkTheme);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
      return;
    }
    const syncTheme = () => {
      setIsDark(detectDarkTheme());
    };
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === "undefined") {
      return;
    }

    const mounted = mountEChartsInstance(el, {
      theme: isDark ? "dark" : undefined,
      initChart,
    });
    instanceRef.current = mounted.chart;

    return () => {
      mounted.cleanup();
      instanceRef.current = null;
    };
  }, [initChart, isDark]);

  useEffect(() => {
    instanceRef.current?.setOption({ backgroundColor: "transparent", ...option }, true);
  }, [option, isDark, initChart]);

  return (
    <div
      aria-label={ariaLabel}
      className={className}
      ref={containerRef}
      role={ariaLabel ? "img" : undefined}
      style={{ height: `${height}px`, width: "100%" }}
    />
  );
}
